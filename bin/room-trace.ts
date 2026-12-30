// Writes backend/internal/game/testdata/room-trace.json.gz: scripted rides simulated by the TypeScript
// room (src/server/room.ts) on a fixed clock, every message each person received, and the route
// data the room used. The Go rooms (backend/internal/game) must reproduce it: run this again after
// changing room physics, the pack or the protocol, and keep both sides in step.
//   bun bin/room-trace.ts
import { readSnapFrame } from "@shared/snapshotCodec";
import { writeFileSync } from "node:fs";
import { Room } from "../src/server/room";
import { PACK } from "../src/server/pack";
import { appearanceForSeed, normalizeAppearance } from "../src/shared/appearance";
import { BIKE_APPEARANCE_PRESETS, normalizeBikeAppearance } from "../src/shared/bikeAppearance";
import type { MapData } from "../src/shared/mapFormat";

type Event = { tick: number; kind: "join" | "msg" | "leave" | "drop"; id: string; rider?: string; join?: Record<string, unknown>; msg?: Record<string, unknown>; bridged?: Record<string, unknown> };

function scenario(name: string, map: MapData, script: (tick: number, act: Actor) => void, ticks: number, opts: { private?: boolean; devTools?: boolean } = {}) {
  const T0 = 1_750_000_000_000;
  let clock = T0;
  const realNow = Date.now;
  Date.now = () => clock;
  try {
    const room = new Room(map); room.devTools = opts.devTools ?? true;
    room.privateRoom = !!opts.private;
    const internals = room as unknown as { gradeSamples: number[]; headwindSamples: number[]; rollingSamples?: number[]; trackLength: number; step(): void; riders: Map<string, { appearance: unknown; bikeAppearance: unknown }> };
    const inbox: Record<string, unknown[]> = {}, events: Event[] = [];
    const sockets: Record<string, { data: { id: string }; send(m: string): void; readyState: number }> = {};
    const act: Actor = {
      join(id, info) {
        inbox[id] = [];
        // A v2 rider's binary snapshots are recorded read back, marked bin (the Go test reads its own so).
        const ws = { data: { id }, send: (m: string | Uint8Array) => inbox[id].push(typeof m === "string" ? JSON.parse(m) : { t: "snap", bin: true, ...readSnapFrame(m)! }), readyState: 1 };
        sockets[id] = ws;
        const at = info.at as { s: number; lap: number } | undefined;
        const rider = room.add(ws as never, info.name as string, info.appearance as never, info.bikeAppearance as never, at, info.pack as never, info.weightKg as never, info.pacerWkg as never, info.ftp as never, info.seat as never);
        // What the backend adds for a signed-in rider: their account, and their weight for races.
        if (typeof info.userId === "string") (rider as { userId?: string }).userId = info.userId;
        if (typeof info.raceKg === "number") (rider as { raceKg?: number }).raceKg = info.raceKg;
        if (info.binary === true) (rider as { binary?: boolean }).binary = true;
        for (const peer of room.rosterFor(rider.id)) ws.send(JSON.stringify({ t: "join", rider: peer }));
        // What the game server hands the Go room: the looks already normalized.
        events.push({ tick: currentTick, kind: "join", id, join: { ...info, appearance: rider.appearance, bikeAppearance: rider.bikeAppearance } });
      },
      send(id, msg) {
        const rider = internals.riders.get(id)!;
        let bridged = msg;
        if (msg.t === "appearance") bridged = { ...msg, appearance: normalizeAppearance(msg.appearance, rider.appearance as never) };
        if (msg.t === "bikeAppearance") bridged = { ...msg, bikeAppearance: normalizeBikeAppearance(msg.bikeAppearance, rider.bikeAppearance as never) };
        room.handle(rider as never, msg as never);
        events.push({ tick: currentTick, kind: "msg", id, msg: bridged });
      },
      leave(id) { room.remove(id); events.push({ tick: currentTick, kind: "leave", id }); },
      // A connection ending (`id`, the connection's): its rider leaves only while it is still theirs.
      drop(id, rider) { room.remove(rider, sockets[id] as never); events.push({ tick: currentTick, kind: "drop", id, rider }); },
    };
    let currentTick = 0;
    for (currentTick = 0; currentTick < ticks; currentTick++) {
      script(currentTick, act);
      internals.step();
      clock += 50;
    }
    return {
      name, start: T0, stepMs: 50, ticks, devTools: room.devTools,
      env: {
        map: name, length: internals.trackLength, closed: map.closed !== false, grades: internals.gradeSamples, headwinds: internals.headwindSamples, ...(internals.rollingSamples ? { rollings: internals.rollingSamples } : {}),
        bots: PACK.map((_, i) => ({ appearance: appearanceForSeed(`pack-${i}`), bikeAppearance: normalizeBikeAppearance(BIKE_APPEARANCE_PRESETS[(i * 2 + 1) % BIKE_APPEARANCE_PRESETS.length].style) })),
        pacer: { appearance: appearanceForSeed("pacer"), bikeAppearance: normalizeBikeAppearance(BIKE_APPEARANCE_PRESETS[0].style) },
        ...(opts.private ? { private: true } : {}),
        // What the game server hands the Go room (`roomEnvironment`): the timed segments' spans.
        ...(map.meta.segments?.length ? { segments: map.meta.segments.map(({ id, startS, endS }) => ({ id, startS, endS })) } : {}),
      },
      events, inbox,
    };
  } finally {
    Date.now = realNow;
  }
}

interface Actor {
  join(id: string, info: Record<string, unknown>): void;
  send(id: string, msg: Record<string, unknown>): void;
  leave(id: string): void;
  drop(id: string, rider: string): void;
}

// A hilly, windy 5 km loop.
const n = 96, R = 800;
const loop: MapData = {
  closed: true, length: Math.PI * 2 * R,
  controlPoints: Array.from({ length: n }, (_, i) => { const a = i / n * Math.PI * 2; return { x: Math.cos(a) * R, y: 25 * Math.sin(3 * a) + 8 * Math.sin(11 * a), z: Math.sin(a) * R }; }),
  meta: { name: "trace-loop", seed: 1, weather: "windy" },
} as never;
// A 600 m point-to-point climb then drop.
const line: MapData = {
  closed: false, length: 600,
  controlPoints: Array.from({ length: 25 }, (_, i) => ({ x: i * 25, y: i < 14 ? i * 2.2 : (24 - i) * 3, z: Math.sin(i / 3) * 6 })),
  meta: { name: "trace-line", seed: 2, weather: "sunny" },
} as never;

let seq = 0;
const keyboard = (tick: number, extra: Record<string, unknown> = {}) => ({ t: "input", pedal: tick % 400 < 380 ? 1 : .4, brake: 0, seq: ++seq, ...extra });
const loopTrace = scenario("trace-loop", loop, (tick, act) => {
  if (tick === 0) act.join("h1", { name: "Ana", pack: "steady", at: { s: 100, lap: 2 }, appearance: { skin: 3 }, weightKg: 58.5 });
  if (tick === 100) act.join("h2", { name: "Ben the very long name that gets cut", pack: "strong", weightKg: 260, pacerWkg: 2.84, binary: true });
  // Ana's pace partner: set, changed, then sent home.
  if (tick === 150) act.send("h1", { t: "pacer", wkg: 3.3 });
  if (tick === 610) act.send("h1", { t: "pacer", wkg: 2.1 });
  if (tick === 880) act.send("h1", { t: "pacer", wkg: null });
  if (tick < 900) act.send("h1", keyboard(tick, tick >= 200 && tick < 400 ? { attack: 1 } : {}));
  if (tick >= 100 && !(tick >= 1200 && tick < 1260)) act.send("h2", { t: "input", pedal: 0, brake: tick >= 1300 && tick < 1320 ? 1 : 0, seq: ++seq, trainer: { power: 180 + (tick % 200), cadence: 85 + (tick % 7) } });
  if (tick === 500) act.send("h1", { t: "appearance", appearance: { jersey: "#ff3300" } });
  if (tick === 520) act.send("h2", { t: "bikeAppearance", bikeAppearance: { frame: "#00ff88" } });
  if (tick === 650) act.send("h1", { t: "ping", ts: 1234.5 });
  if (tick === 700) act.send("h1", { t: "pack", level: "easy" });
  if (tick === 900) act.leave("h1");
  if (tick === 1100) act.send("h2", { t: "celebrate" });
  // Ride ons: Ana to Ben (told both ways), again too soon (dropped), to herself and to a bot
  // (dropped); Ben back to Ana.
  if (tick === 300 || tick === 850) act.send("h1", { t: "rideOn", to: "h2" });
  if (tick === 310) act.send("h1", { t: "rideOn", to: "h1" });
  if (tick === 320) act.send("h1", { t: "rideOn", to: "pack-0" });
  if (tick === 400) act.send("h2", { t: "rideOn", to: "h1" });
  if (tick === 1400) act.send("h2", { t: "teleport", s: 4000 });
  if (tick === 1500) act.send("h2", { t: "pack", level: "off" });
}, 1600);
const lineTrace = scenario("trace-line", line, (tick, act) => {
  if (tick === 0) act.join("r1", { name: "Cy", userId: "u-cy", pacerWkg: 3 });
  // A race asked for longer than the road left is cut to it.
  if (tick === 100) act.send("r1", { t: "race", action: "start", distance: 5000 });
  // Not a private room: keeping together isn't its choice.
  if (tick === 50) act.send("r1", { t: "together", on: true });
  act.send("r1", keyboard(tick));
}, 2400);
// A race: for accounts (a guest's start and join refused), counted down, joined (twice), left and
// rejoined too late; at the gun the keyboard riders are out (it is for play), and a basic trainer's
// wheel-speed estimate (not a measurement); won on a trainer, a rider with power set by hand flagged,
// a power that turned estimated after the gun marked so, a trainer rider who rode 15 s on the
// keyboard flagged (rolling through it: no keyboard watts in the race), results cleared, then the
// next race started.
const raceTrace = scenario("trace-race", loop, (tick, act) => {
  if (tick === 0) act.join("a1", { name: "Ana", userId: "u-ana", pack: "strong", weightKg: 61 });
  if (tick === 5) act.join("b1", { name: "Ben", userId: "u-ben", weightKg: 82 });
  // A guest: no race of their own, and no place in Ana's.
  if (tick === 6) act.join("z1", { name: "Zed", weightKg: 70 });
  if (tick === 8) act.send("z1", { t: "race", action: "start", distance: 1500 });
  if (tick === 12) act.send("z1", { t: "race", action: "join" });
  if (tick >= 6) act.send("z1", { t: "input", pedal: 0, brake: 0, seq: ++seq, trainer: { power: 200, cadence: 85 } });
  if (tick === 10) act.send("a1", { t: "race", action: "start", distance: 1200 });
  if (tick === 20) act.send("b1", { t: "race", action: "start", distance: 900 });
  if (tick === 30 || tick === 40) act.send("b1", { t: "race", action: "join" });
  if (tick === 60) act.join("c1", { name: "Cleo", userId: "u-cleo", weightKg: 70 });
  if (tick === 70) act.send("c1", { t: "race", action: "join" });
  if (tick === 200) act.send("c1", { t: "race", action: "leave" });
  if (tick === 400) act.send("c1", { t: "race", action: "join" });
  if (tick === 900) act.send("c1", { t: "wattOverride", w: 330 });
  if (tick === 1500) act.send("a1", { t: "wattOverride", w: 360 });
  if (tick === 5800) act.send("b1", { t: "race", action: "start", distance: 700 });
  if (tick === 5900) act.leave("b1");
  act.send("a1", keyboard(tick, tick % 300 < 40 ? { attack: 1 } : {}));
  if (tick >= 5 && tick < 5900) act.send("b1", { t: "input", pedal: 0, brake: 0, seq: ++seq, trainer: { power: 250 + (tick % 13), cadence: 88 } });
  if (tick >= 60) act.send("c1", keyboard(tick));
  if (tick === 65) act.join("d1", { name: "Dev", userId: "u-dev", weightKg: 75 });
  if (tick === 75) act.send("d1", { t: "race", action: "join" });
  if (tick >= 65) act.send("d1", { t: "input", pedal: 0, brake: 0, seq: ++seq, trainer: { power: 230 + (tick % 11), cadence: 90, ...(tick >= 400 ? { est: 1 } : {}) } });
  // The keyboard category: Eve on the keyboard throughout (a light stated weight: the keyboard
  // rider's counts), Finn on a trainer who rides 15 s of it on the keyboard.
  if (tick === 66) act.join("e1", { name: "Eve", userId: "u-eve", weightKg: 52 });
  if (tick === 76) act.send("e1", { t: "race", action: "join" });
  if (tick >= 66) act.send("e1", keyboard(tick));
  if (tick === 67) act.join("f1", { name: "Finn", userId: "u-finn", weightKg: 68 });
  if (tick === 77) act.send("f1", { t: "race", action: "join" });
  if (tick >= 67) act.send("f1", tick >= 1000 && tick < 1300 ? keyboard(tick) : { t: "input", pedal: 0, brake: 0, seq: ++seq, trainer: { power: 240 + (tick % 7), cadence: 86 } });
  // Weight for races (what the backend adds for an account): Gus states 64 kg but stood at 71 this
  // week, so he races at 71 (and is judged at it) until he finishes; Hal's week was lighter than
  // today, so he races at his own.
  if (tick === 68) act.join("g1", { name: "Gus", userId: "u-gus", weightKg: 64, raceKg: 71, binary: true });
  if (tick === 78) act.send("g1", { t: "race", action: "join" });
  if (tick >= 68) act.send("g1", { t: "input", pedal: 0, brake: 0, seq: ++seq, trainer: { power: 245 + (tick % 5), cadence: 90 } });
  if (tick === 69) act.join("h1", { name: "Hal", userId: "u-hal", weightKg: 80, raceKg: 77 });
  if (tick === 79) act.send("h1", { t: "race", action: "join" });
  if (tick >= 69) act.send("h1", { t: "input", pedal: 0, brake: 0, seq: ++seq, trainer: { power: 255 + (tick % 3), cadence: 92 } });
  // Ivy on a basic trainer (power estimated from wheel speed) from the start: out at the gun.
  if (tick === 70) act.join("i1", { name: "Ivy", userId: "u-ivy", weightKg: 66 });
  if (tick === 80) act.send("i1", { t: "race", action: "join" });
  if (tick >= 70) act.send("i1", { t: "input", pedal: 0, brake: 0, seq: ++seq, trainer: { power: 240, cadence: 88, est: 1 } });
  // Jo's trainer says `est: true` (not the protocol's 1): a message neither room reads, so no
  // trainer, and out at the gun (the TypeScript room once read it as a measured 240 W).
  if (tick === 71) act.join("j1", { name: "Jo", userId: "u-jo", weightKg: 70 });
  if (tick === 81) act.send("j1", { t: "race", action: "join" });
  if (tick >= 71) act.send("j1", { t: "input", pedal: 0, brake: 0, seq: ++seq, trainer: { power: 240, cadence: 88, est: true } });
  // Kai's trainer gives no reading (its power signal gone): no measured power, out at the gun (it was
  // a measured 0 W and raced). Lea's drops for 5 s mid-race: those seconds have no power, not 0 W.
  if (tick === 72) act.join("k1", { name: "Kai", userId: "u-kai", weightKg: 72 });
  if (tick === 82) act.send("k1", { t: "race", action: "join" });
  if (tick >= 72) act.send("k1", { t: "input", pedal: 0, brake: 0, seq: ++seq, trainer: { cadence: 0 } });
  if (tick === 73) act.join("l1", { name: "Lea", userId: "u-lea", weightKg: 63 });
  if (tick === 83) act.send("l1", { t: "race", action: "join" });
  if (tick >= 73) act.send("l1", { t: "input", pedal: 0, brake: 0, seq: ++seq, trainer: tick >= 1600 && tick < 1700 ? { cadence: 0 } : { power: 235 + (tick % 9), cadence: 89 } });
}, 6000);

// A pack at the rider's own level: sized from their FTP and weight, re-sized when the FTP changes;
// a second rider's FTP changes nothing (the first rider's pack holds).
const matchTrace = scenario("trace-match", loop, (tick, act) => {
  if (tick === 0) act.join("m1", { name: "Mia", pack: "match", weightKg: 60, ftp: 240 });
  if (tick === 20) act.join("m2", { name: "Max", weightKg: 90, ftp: 180 });
  if (tick === 300) act.send("m1", { t: "ftp", w: 180 });
  if (tick === 320) act.send("m2", { t: "ftp", w: 300 });
  if (tick === 340) act.send("m1", { t: "ftp", w: 9999 });
  act.send("m1", keyboard(tick));
  if (tick >= 20) act.send("m2", { t: "input", pedal: 0, brake: 0, seq: ++seq, trainer: { power: 200, cadence: 90 } });
}, 700);
// Keep together in a private room: a strong rider, a weak one and a keyboard rider, towed toward
// their middle; one paused a while (brakes full on) is out of the group, neither towed nor holding
// the others back; not while a race is on; switched off again. (A public room ignores the switch:
// the line trace asks.)
const togetherTrace = scenario("trace-together", loop, (tick, act) => {
  if (tick === 0) act.join("k1", { name: "Kai", userId: "u-kai", weightKg: 70, at: { s: 100, lap: 0 } });
  if (tick === 5) act.join("l1", { name: "Lu", weightKg: 64, at: { s: 95, lap: 0 } });
  if (tick === 10) act.join("m1", { name: "Mo", weightKg: 80, at: { s: 90, lap: 0 } });
  if (tick === 20) act.send("l1", { t: "together", on: true });
  if (tick === 30) act.send("m1", { t: "together", on: true });
  if (tick === 2000) act.send("k1", { t: "race", action: "start", distance: 900 });
  if (tick === 3200) act.send("l1", { t: "together", on: false });
  if (tick === 3300) act.join("n1", { name: "Nia", weightKg: 58, at: { s: 400, lap: 0 } });
  // A newcomer with no place of its own (a new ride's first hello) starts on the group's wheel.
  if (tick === 3310) act.join("o1", { name: "Oto", weightKg: 72 });
  if (tick === 3330) act.leave("o1");
  // A group workout: started (and so kept together again), a non-host's pause and an empty workout
  // ignored, paused, resumed, sought; its host leaves (the next person hosts), then it's stopped.
  // One with no step to ride is refused; a short one ends by itself 10 s after its last second, and
  // then anyone starts the next.
  const sweetSpot = { name: "Group sweet spot", steps: [{ duration: 60, from: .5, to: .75 }, { duration: 120, from: .9, to: .9 }, { duration: 60, from: .5, to: .5, free: true }] };
  if (tick === 3350) act.send("n1", { t: "group", action: "start", workout: sweetSpot });
  if (tick === 3360) act.send("m1", { t: "group", action: "start", workout: { name: "x", steps: [] } });
  if (tick === 3400) act.send("l1", { t: "group", action: "pause" });
  if (tick === 3420) act.send("n1", { t: "group", action: "pause" });
  if (tick === 3460) act.send("n1", { t: "group", action: "resume" });
  if (tick === 3480) act.send("n1", { t: "group", action: "seek", elapsed: 120.4 });
  if (tick === 3500) act.leave("n1");
  if (tick === 3550) act.send("k1", { t: "group", action: "stop" });
  if (tick === 3552) act.send("l1", { t: "group", action: "start", workout: { name: "none", steps: [{ duration: "60", from: 1, to: 1 }, { duration: 0, from: 1, to: 1 }] } });
  if (tick === 3555) act.send("m1", { t: "group", action: "start", workout: { name: "Openers", steps: [{ duration: 1, from: 1.2, to: 1.2 }, { duration: "5", from: 1, to: 1 }, 7, null] } });
  if (tick === 3790) act.send("l1", { t: "group", action: "start", workout: { name: "Next", steps: [{ duration: 60, from: .6, to: .6 }] } });
  act.send("k1", { t: "input", pedal: 0, brake: 0, seq: ++seq, trainer: { power: 320, cadence: 92 } });
  if (tick >= 5) act.send("l1", { t: "input", pedal: 0, brake: 0, seq: ++seq, trainer: { power: 170, cadence: 85 } });
  if (tick >= 10) act.send("m1", tick >= 1000 && tick < 1400 ? { t: "input", pedal: 0, brake: 1, seq: ++seq } : keyboard(tick));
  if (tick >= 3300 && tick < 3500) act.send("n1", keyboard(tick));
}, 3800, { private: true });
const tows = Object.values(togetherTrace.inbox).flat().filter((m: any) => m.t === "snap").flatMap((m: any) => m.riders.map((r: any) => r.tow ?? 0));
console.log("together", tows.filter(Boolean).length, "towed rider-ticks, max", Math.max(...tows.map(Math.abs)), "N");
console.log("group", JSON.stringify(togetherTrace.inbox.k1.filter((m: any) => m.t === "group").map((m: any) => m.group && [m.group.id, m.group.host, m.group.startAt - togetherTrace.start, m.group.pausedAt && m.group.pausedAt - togetherTrace.start])));
// The bunch: a keyboard rider joins a steady pack on a flat loop, sits in on its wheels (the pedal
// eased), attacks off the front and is waited for; a second rider on a trainer rides in it too.
// A real-world loop's street data: tarmac, with a gravel stretch (a fifth of it) and a pedestrian street (paving).
const flat: MapData = { ...loop, controlPoints: loop.controlPoints.map((p, i) => ({ ...p, y: 0, h: 3, ...(i >= 20 && i < 40 ? { u: 1 } : {}), ...(i >= 60 && i < 66 ? { k: 11 } : {}) })), meta: { name: "trace-flat", seed: 3, weather: "sunny" } } as never;
const bunchTrace = scenario("trace-bunch", flat, (tick, act) => {
  if (tick === 0) act.join("k1", { name: "Kai", pack: "steady", weightKg: 70 });
  if (tick === 400) act.join("t1", { name: "Tea", weightKg: 64 });
  act.send("k1", keyboard(tick, tick >= 2400 && tick < 2600 ? { attack: 1 } : {}));
  if (tick >= 400) act.send("t1", { t: "input", pedal: 0, brake: 0, seq: ++seq, trainer: { power: 175 + (tick % 9), cadence: 88 } });
}, 3600);
// A crowd (snapshots, SNAP_NEAR_M): 40 people joined 4 m apart, more than a snapshot's 33 nearest,
// on trainers at different watts, so the bunch strings out and each person's nearest change; one
// starts 2 km up the road (out of reach: on full ticks only).
const crowdTrace = scenario("trace-crowd", loop, (tick, act) => {
  // Half of them on v2 clients (binary snapshots), half on v1 (JSON).
  if (tick < 40) act.join(`c${tick}`, { name: `C${tick}`, pack: "off", weightKg: 60 + tick, at: { s: 50 + tick * 4, lap: 0 }, binary: tick % 2 === 0 });
  if (tick === 40) act.join("far", { name: "Far", pack: "off", weightKg: 70, at: { s: 2050, lap: 0 } });
  for (let i = 0; i < Math.min(tick, 40); i++) act.send(`c${i}`, { t: "input", pedal: 0, brake: 0, seq: ++seq, trainer: { power: 120 + i * 7, cadence: 90 } });
  if (tick > 40) act.send("far", { t: "input", pedal: 0, brake: 0, seq: ++seq, trainer: { power: 200, cadence: 90 } });
}, 600);
// Timed segments: a sprint and a climb back to back, and one over the loop's line. Ana on a trainer
// rides the sprint and the climb (verified); Ben on the keyboard (his own category, unmeasured);
// Cleo joins halfway up the sprint (untimed) and rides the climb from its start (timed); Dev, his
// power set by hand, rides over the line (flagged), then is put just before the climb (the end of
// the sprint, untimed) and taken off the climb halfway (untimed). Eve, signed in, states 58 kg on
// an 80 kg week: her sprint is timed, flagged lighter than her week (on no board).
const segmented: MapData = { ...loop, meta: { ...loop.meta, name: "trace-segments", segments: [
  { id: "sprint", name: "Sprint", startS: 300, endS: 500, kind: "sprint" }, { id: "climb", name: "Climb", startS: 500, endS: 900, kind: "kom" }, { id: "line", name: "Over the line", startS: 4900, endS: 120 },
] } } as never;
const segmentTrace = scenario("trace-segments", segmented, (tick, act) => {
  if (tick === 0) { act.join("a2", { name: "Ana", pack: "off", at: { s: 250, lap: 0 }, weightKg: 61 }); act.join("b2", { name: "Ben", pack: "off", at: { s: 280, lap: 0 }, weightKg: 82 }); act.join("d2", { name: "Dev", pack: "off", at: { s: 4880, lap: 0 }, weightKg: 75 }); }
  if (tick === 40) act.join("c2", { name: "Cleo", pack: "off", at: { s: 420, lap: 0 }, weightKg: 70 });
  if (tick === 3) act.join("e2", { name: "Eve", userId: "u-eve", pack: "off", at: { s: 260, lap: 0 }, weightKg: 58, raceKg: 80 });
  if (tick >= 3) act.send("e2", { t: "input", pedal: 0, brake: 0, seq: ++seq, trainer: { power: 270 + (tick % 11), cadence: 90 } });
  if (tick === 2) act.send("d2", { t: "wattOverride", w: 800 });
  if (tick === 1000) act.send("d2", { t: "teleport", s: 495 });
  if (tick === 1150) act.send("d2", { t: "teleport", s: 1500 });
  act.send("a2", { t: "input", pedal: 0, brake: 0, seq: ++seq, trainer: { power: 300 + (tick % 17), cadence: 92 } });
  act.send("b2", keyboard(tick));
  act.send("d2", { t: "input", pedal: 1, brake: 0, seq: ++seq });
  if (tick >= 40) act.send("c2", { t: "input", pedal: 0, brake: 0, seq: ++seq, trainer: { power: 260 + (tick % 9), cadence: 88 } });
}, 1300);
// Back at speed (a reconnect, a deploy): Rae comes back at 11 m/s before the sprint, which she
// begins within SEGMENT_ROLL_IN_S (untimed), then the climb after it (timed); Sam comes back
// stopped (v 0: brakes on until his first input, as before) and his sprint is timed.
const rollInTrace = scenario("trace-roll-in", segmented, (tick, act) => {
  if (tick === 0) { act.join("r3", { name: "Rae", pack: "off", at: { s: 100, lap: 0, v: 11 }, weightKg: 60 }); act.join("s3", { name: "Sam", pack: "off", at: { s: 200, lap: 0, v: 0 }, weightKg: 75 }); }
  act.send("r3", { t: "input", pedal: 0, brake: 0, seq: ++seq, trainer: { power: 280 + (tick % 13), cadence: 90 } });
  if (tick >= 5) act.send("s3", { t: "input", pedal: 0, brake: 0, seq: ++seq, trainer: { power: 260 + (tick % 7), cadence: 88 } });
}, 2400);
// Where a private room's newcomer starts: Ada waits on the line (no input: brakes on), so Ben, who
// joins her there, starts on the line too, not a lap's end ahead of it; Cal, later, starts on Ben's
// wheel, the one riding, not by Ada.
const joinLoopTrace = scenario("trace-join-loop", loop, (tick, act) => {
  if (tick === 0) act.join("a6", { name: "Ada", pack: "off" });
  if (tick === 1) act.join("b6", { name: "Ben", pack: "off" });
  if (tick >= 2) act.send("b6", keyboard(tick));
  if (tick === 300) act.join("c6", { name: "Cal", pack: "off" });
  if (tick > 300) act.send("c6", keyboard(tick));
}, 400, { private: true });
// On a point-to-point route: Dot has finished (her game still sending), Eli rides; Fay starts on
// Eli's wheel, not at the finish.
const joinLineTrace = scenario("trace-join-line", line, (tick, act) => {
  if (tick === 0) { act.join("d6", { name: "Dot", pack: "off", at: { s: 1e6, lap: 0 } }); act.join("e6", { name: "Eli", pack: "off", at: { s: 200, lap: 0, v: 6 } }); }
  act.send("d6", keyboard(tick));
  act.send("e6", keyboard(tick));
  if (tick === 40) act.join("f6", { name: "Fay", pack: "off" });
  if (tick > 40) act.send("f6", keyboard(tick));
}, 200, { private: true });
// Kept together over a segment (a private room): a strong rider and a weak one ride the sprint, the
// group's pull in their times: each is told so (towed), and neither time is for a board.
const togetherSegmentTrace = scenario("trace-segments-together", segmented, (tick, act) => {
  if (tick === 0) { act.join("f3", { name: "Fin", userId: "u-fin", pack: "off", at: { s: 240, lap: 0 }, weightKg: 72 }); act.join("g3", { name: "Gil", userId: "u-gil", pack: "off", at: { s: 250, lap: 0 }, weightKg: 70 }); }
  if (tick === 10) act.send("f3", { t: "together", on: true });
  act.send("f3", { t: "input", pedal: 0, brake: 0, seq: ++seq, trainer: { power: 360 + (tick % 13), cadence: 95 } });
  act.send("g3", { t: "input", pedal: 0, brake: 0, seq: ++seq, trainer: { power: 160 + (tick % 7), cadence: 85 } });
}, 900, { private: true });
// A segment ridden in a race: the room holds Hana at her week's weight (66 kg, she states 60), so the
// sprint isn't lighter; the climb after the race's line is (she rides on at her own).
const raceSegmentTrace = scenario("trace-segments-race", segmented, (tick, act) => {
  if (tick === 0) act.join("h5", { name: "Hana", userId: "u-hana", pack: "off", at: { s: 250, lap: 0 }, weightKg: 60, raceKg: 66 });
  if (tick === 5) act.send("h5", { t: "race", action: "start", distance: 300 });
  act.send("h5", { t: "input", pedal: 0, brake: 0, seq: ++seq, trainer: { power: 280 + (tick % 9), cadence: 90 } });
}, 1600);
// Fair play, as on a public server (no development tools): power set by hand is refused; a pace
// partner shelters nobody (Fay starts on its wheel); a pack asked for while a race counts down or
// runs waits for its end (the field rides as it lined up), then the room's latest choice holds.
const fairTrace = scenario("trace-fair", loop, (tick, act) => {
  if (tick === 0) act.join("f1", { name: "Fay", userId: "u-fay", pack: "steady", weightKg: 66, pacerWkg: 4.5, at: { s: 200, lap: 0 } });
  if (tick === 20) act.send("f1", { t: "wattOverride", w: 900 });
  if (tick === 30) act.join("g1", { name: "Gil", userId: "u-gil", weightKg: 74, at: { s: 190, lap: 0 } });
  if (tick === 60) act.send("f1", { t: "race", action: "start", distance: 600 });
  if (tick === 70) act.send("g1", { t: "race", action: "join" });
  if (tick === 100) act.send("f1", { t: "pack", level: "strong" });
  if (tick === 400) act.send("f1", { t: "pack", level: "off" });
  if (tick === 500) act.send("f1", { t: "ftp", w: 290 });
  act.send("f1", keyboard(tick));
  if (tick >= 30) act.send("g1", { t: "input", pedal: 0, brake: 0, seq: ++seq, trainer: { power: 230 + (tick % 11), cadence: 90 } });
}, 3000, { devTools: false });
// The pack waits for a person who hasn't set off (Ria reads her first ride's questions for 10 s),
// then rides with her; it goes with the last person, and the next one alone gets a pack of their
// own around them (Ben joins half a lap away).
const regatherTrace = scenario("trace-regather", loop, (tick, act) => {
  if (tick === 0) act.join("r1", { name: "Ria", pack: "steady", weightKg: 64 });
  if (tick >= 100 && tick < 200) act.send("r1", keyboard(tick));
  if (tick === 200) act.leave("r1");
  if (tick === 900) act.join("r2", { name: "Ben", pack: "steady", weightKg: 80, at: { s: 1000, lap: 0 } });
  if (tick >= 900) act.send("r2", keyboard(tick));
}, 1300);
// Seats: Ada, racing, drops and comes back on a new connection within the hold (still in the race,
// as herself); Bo's new connection takes him over before his old one is known to be gone (that
// one's end changes nothing; on the keyboard, he was out of the race at the gun); Ada drops again
// and isn't back: out when the hold ends; Cy, not racing, leaves at once.
const seatTrace = scenario("trace-seat", loop, (tick, act) => {
  if (tick === 0) { act.join("a1", { name: "Ada", userId: "u-ada", weightKg: 60, seat: "seat-ada-0123456789" }); act.join("b1", { name: "Bo", userId: "u-bo", weightKg: 80, seat: "seat-bo-0123456789ab" }); act.join("c1", { name: "Cy", userId: "u-cy", weightKg: 70, seat: "seat-cy-0123456789ab" }); }
  if (tick === 10) act.send("a1", { t: "race", action: "start", distance: 1500 });
  if (tick === 15) act.send("b1", { t: "race", action: "join" });
  if (tick === 400) act.leave("a1");
  if (tick === 500) act.join("a2", { name: "Ada", userId: "u-ada", weightKg: 60, seat: "seat-ada-0123456789" });
  if (tick === 600) act.join("b2", { name: "Bo", userId: "u-bo", weightKg: 80, seat: "seat-bo-0123456789ab" });
  if (tick === 620) act.drop("b1", "b1");
  if (tick === 700) act.leave("a1");
  if (tick === 720) act.leave("c1");
  if ((tick < 400 || (tick >= 500 && tick < 700))) act.send("a1", { t: "input", pedal: 0, brake: 0, seq: ++seq, trainer: { power: 260 + (tick % 9), cadence: 90 } });
  act.send("b1", keyboard(tick));
  if (tick < 720) act.send("c1", keyboard(tick));
}, 1800);
// A time trial: Tia and Ugo on trainers a wheel apart, the pack racing too; nobody racing drafts or
// gives a draft (Vic rides along outside it, off no racer's wheel); finished, the wheels count again.
const ttTrace = scenario("trace-tt", loop, (tick, act) => {
  if (tick === 0) { act.join("t1", { name: "Tia", userId: "u-tia", pack: "steady", weightKg: 64, at: { s: 20, lap: 0 } }); act.join("u1", { name: "Ugo", userId: "u-ugo", weightKg: 72, at: { s: 17, lap: 0 } }); act.join("v1", { name: "Vic", weightKg: 70, at: { s: 15, lap: 0 } }); }
  if (tick === 10) act.send("t1", { t: "race", action: "start", distance: 1000, tt: true });
  if (tick === 15) act.send("u1", { t: "race", action: "join" });
  act.send("t1", { t: "input", pedal: 0, brake: 0, seq: ++seq, trainer: { power: 240 + (tick % 7), cadence: 90 } });
  act.send("u1", { t: "input", pedal: 0, brake: 0, seq: ++seq, trainer: { power: 250 + (tick % 5), cadence: 88 } });
  act.send("v1", { t: "input", pedal: 0, brake: 0, seq: ++seq, trainer: { power: 250, cadence: 88 } });
}, 5200);
// Every person in, the bots still out have 3 minutes (a winner waited 48 minutes for a bot): Gia,
// her power set by hand far over the easy pack's, is in minutes ahead (over 6: half her time is
// more than 3); the race ends 3 minutes after her, the bots still out unplaced.
const graceTrace = scenario("trace-race-grace", flat, (tick, act) => {
  if (tick === 0) act.join("g4", { name: "Gia", userId: "u-gia", pack: "easy", weightKg: 60 });
  if (tick === 2) act.send("g4", { t: "wattOverride", w: 1500 });
  if (tick === 10) act.send("g4", { t: "race", action: "start", distance: 9000 });
  act.send("g4", { t: "input", pedal: 1, brake: 0, seq: ++seq });
}, 16000);
const graceRace = (graceTrace.inbox.g4 as { t: string; race?: { phase: string; startAt: number; entrants: { id: string; finishMs?: number }[] } }[]).filter(m => m.t === "race" && m.race).map(m => m.race!);
console.log("grace", JSON.stringify(graceRace.map(r => `${r.phase}:${r.entrants.filter(e => e.finishMs !== undefined).length}/${r.entrants.length}`)), "Gia in", graceRace.at(-1)?.entrants.find(e => e.id === "g4")?.finishMs);
const ttDrafts = (id: string, from: number, to: number) => ttTrace.inbox[id].filter((m: any) => m.t === "snap").slice(from, to).filter((m: any) => (m.riders.find((r: any) => r.id === id)?.draft ?? 0) > 0).length;
console.log("tt drafts while racing", ttDrafts("t1", 320, 900), ttDrafts("u1", 320, 900), "finished", ttDrafts("t1", 2700, 3200) + ttDrafts("u1", 2700, 3200));

const seats = Object.values(seatTrace.inbox).flat().filter((m: any) => m.t === "leave" || m.t === "welcome").map((m: any) => `${m.t}:${m.id}`);
console.log("seats", JSON.stringify([...new Set(seats)]));

const fairPacks = fairTrace.inbox.f1.filter((m: any) => m.t === "pack").map((m: any) => m.level);
console.log("fair packs", JSON.stringify(fairPacks), "f1 drafts", fairTrace.inbox.f1.filter((m: any) => m.t === "snap").slice(0, 80).map((m: any) => m.riders.find((r: any) => r.id === "f1")?.draft ?? 0).filter(Boolean).length);

const timed = [segmentTrace, togetherSegmentTrace, raceSegmentTrace, rollInTrace].flatMap(trace => Object.entries(trace.inbox).flatMap(([id, msgs]) => (msgs as { t: string }[]).filter(m => m.t === "segment").map(m => [id, m])));
console.log("segments", JSON.stringify(timed));

writeFileSync(new URL("../backend/internal/game/testdata/room-trace.json.gz", import.meta.url), Bun.gzipSync(JSON.stringify([loopTrace, lineTrace, raceTrace, matchTrace, togetherTrace, bunchTrace, segmentTrace, togetherSegmentTrace, raceSegmentTrace, crowdTrace, fairTrace, seatTrace, regatherTrace, ttTrace, graceTrace, rollInTrace, joinLoopTrace, joinLineTrace])));
const traces = [loopTrace, lineTrace, raceTrace, matchTrace, togetherTrace, bunchTrace, fairTrace, seatTrace, ttTrace], count = (t: typeof loopTrace) => Object.values(t.inbox).reduce((a, m) => a + m.length, 0);
console.log(`wrote ${traces.reduce((a, t) => a + t.events.length, 0)} events, ${traces.reduce((a, t) => a + count(t), 0)} messages`);
for (const t of traces) {
  const races = Object.values(t.inbox).flat().filter((m: any) => m.t === "race");
  console.log(t.name, races.length, "race messages;", JSON.stringify([...new Set(races.map((m: any) => m.race ? `${m.race.id}:${m.race.phase}:${m.race.distance}` : "none"))]));
}
const done = Object.values(raceTrace.inbox).flat().filter((m: any) => m.t === "race" && m.race?.phase === "done").at(-1) as any;
console.log("results", JSON.stringify(done?.race.entrants.map((e: any) => [e.id, e.cat ?? null, e.finishMs, e.verdict, e.flag])));

// The honest-numbers check's cases for the Go port (backend/internal/game/testdata/honesty.json.gz):
// real rides, impossible ones, glitches, gaps; what the TypeScript check says of each.
import { checkEffort, type EffortSample } from "../src/shared/honesty";
const effort = (seconds: number, p: (i: number) => number | undefined, c: (i: number) => number | undefined = () => 90, from = 0): EffortSample[] =>
  Array.from({ length: seconds }, (_, i) => ({ t: (from + i) * 1000, p: p(i), c: c(i) }));
const hcases: { name: string; samples: EffortSample[]; weightKg: number; weightChanged: boolean }[] = [
  { name: "hour at 230 W", samples: effort(3600, i => 230 + ((i * 37) % 11) - 5), weightKg: 75, weightChanged: false },
  { name: "heavy rider 485 W", samples: effort(1200, i => i < 300 ? 485 + (i % 7) : 250 + (i % 5)), weightKg: 119, weightChanged: false },
  { name: "keyboard", samples: effort(1800, () => undefined, () => undefined), weightKg: 75, weightChanged: false },
  { name: "8.3 W/kg", samples: effort(1500, i => 500 + ((i * 37) % 11) - 5), weightKg: 60, weightChanged: false },
  { name: "weight too low", samples: effort(1300, i => 280 + ((i * 37) % 11) - 5), weightKg: 38.4, weightChanged: false },
  { name: "tie in W/kg", samples: effort(400, () => 660), weightKg: 80, weightChanged: false },
  { name: "spike", samples: effort(300, i => i === 150 ? 3100.4 : 200 + (i % 4)), weightKg: 75, weightChanged: false },
  { name: "sticky", samples: effort(300, i => i < 90 ? 250.5 : 200 + (i % 4), () => undefined), weightKg: 75, weightChanged: false },
  { name: "0 rpm", samples: effort(600, i => 200 + ((i * 37) % 11) - 5, i => i > 100 && i < 300 ? 0 : 88), weightKg: 75, weightChanged: false },
  { name: "weight changed", samples: effort(300, i => 200 + (i % 9)), weightKg: 75, weightChanged: true },
  { name: "odd stretch", samples: effort(208, () => 900, () => 95), weightKg: 75, weightChanged: false },
  { name: "gap", samples: [...effort(180, () => 525, () => 95), ...effort(180, () => 526, () => 95, 780)], weightKg: 70, weightChanged: false },
  // A 4-second sprint at the physics' cap between keyboard seconds (no measured power there).
  { name: "short burst", samples: [...effort(30, () => 250), ...effort(3, () => undefined, () => undefined, 30), ...effort(4, () => 2500, () => 120, 33), ...effort(3, () => undefined, () => undefined, 37), ...effort(30, () => 250, () => 90, 40)], weightKg: 75, weightChanged: false },
  { name: "short honest sprint", samples: [...effort(30, () => 250), ...effort(3, () => undefined, () => undefined, 30), ...effort(4, () => 1400, () => 120, 33), ...effort(3, () => undefined, () => undefined, 37), ...effort(30, () => 250, () => 90, 40)], weightKg: 75, weightChanged: false },
  { name: "watts a typed weight can't buy", samples: effort(1200, i => i >= 300 && i < 600 ? 1382 : 250 + (i % 5)), weightKg: 200, weightChanged: false },
  { name: "segment at 1382 W", samples: effort(274, () => 1382), weightKg: 200, weightChanged: false },
  { name: "everything", samples: effort(1500, i => i === 10 ? 2700 : i < 700 ? 610 : 610 - (i % 2), () => 0), weightKg: 70, weightChanged: true },
];
writeFileSync(new URL("../backend/internal/game/testdata/honesty.json.gz", import.meta.url), Bun.gzipSync(JSON.stringify(hcases.map(c => ({ ...c, want: checkEffort(c.samples, c.weightKg, c.weightChanged) })))));
console.log("honesty cases", hcases.length, JSON.stringify(hcases.map(c => checkEffort(c.samples, c.weightKg, c.weightChanged).flags.map(f => f.rule))));
