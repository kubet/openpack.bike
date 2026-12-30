import { fitCrc } from "./fitImport";
import { heldPeak, meanMax, moving } from "../rideAnalysis";

/** One second of a ride. Distance is what the ride counter showed (m), altitude in metres. */
export interface RideSample {
  /** Epoch ms. */
  t: number;
  d: number;
  alt: number;
  /** m/s */
  v: number;
  /** W, when measured (a trainer or power meter). */
  p?: number;
  /** rpm, when a sensor or the keyboard model gave one. */
  c?: number;
  /** bpm, when a heart-rate strap is paired. */
  hr?: number;
  /** Degrees, on routes placed on the real map. */
  lat?: number;
  /** Route station (m): where the ghost of this ride rides (`rideGhost.ts`); not in the file. */
  s?: number;
  lon?: number;
  // What the ride's analysis needs (rideStream.ts → the account's analysis); not in the file.
  /** W the physics used: measured, or the keyboard's game watts. */
  sp?: number;
  /** Road grade (rise over run), headwind (m/s, negative behind) and the surface's rolling resistance. */
  g?: number;
  w?: number;
  cr?: number;
  /** W drafting saved. */
  dr?: number;
  /** The trainer's target (W), in ERG or a workout. */
  tg?: number;
  /** Where the power came from: t measured, e estimated from wheel speed, k the keyboard. */
  src?: "t" | "e" | "k";
}
/** The ride clock starting and stopping (pause, resume, a saved ride continued later). */
export interface RideTimerEvent { t: number; kind: "start" | "stop" }
export interface RideTotals { distance: number; time: number; climb: number; energy: number; maxSpeed: number; /** Calories burned (calories.ts), when power or heart rate gave them. */ kcal?: number }

/** FIT timestamps count seconds from 1989-12-31T00:00:00Z. */
const FIT_EPOCH_MS = 631065600000;
const fitTime = (ms: number) => Math.max(0, Math.floor((ms - FIT_EPOCH_MS) / 1000));
const semicircles = (degrees: number) => Math.round(degrees * 2147483648 / 180);

// Base types: enum, uint8, uint16, sint32, uint32, uint32z.
const ENUM = 0x00, UINT8 = 0x02, UINT16 = 0x84, SINT32 = 0x85, UINT32 = 0x86, UINT32Z = 0x8c;
const SIZE: Record<number, number> = { [ENUM]: 1, [UINT8]: 1, [UINT16]: 2, [SINT32]: 4, [UINT32]: 4, [UINT32Z]: 4 };
const INVALID: Record<number, number> = { [ENUM]: 0xff, [UINT8]: 0xff, [UINT16]: 0xffff, [SINT32]: 0x7fffffff, [UINT32]: 0xffffffff, [UINT32Z]: 0 };
/** Valid range of each type: the invalid value is never written for a real reading. */
const RANGE: Record<number, [number, number]> = { [ENUM]: [0, 0xfe], [UINT8]: [0, 0xfe], [UINT16]: [0, 0xfffe], [SINT32]: [-0x7fffffff, 0x7ffffffe], [UINT32]: [0, 0xfffffffe], [UINT32Z]: [1, 0xffffffff] };
type Field = [number, number];

// Message and field numbers from the FIT profile (21.x).
const FILE_ID = 0, SESSION = 18, LAP = 19, RECORD = 20, EVENT = 21, ACTIVITY = 34;
const CYCLING = 2, VIRTUAL_ACTIVITY = 58, DEVELOPMENT = 255;

class FitWriter {
  private bytes: number[] = [];
  private local = new Map<number, { local: number; fields: Field[] }>();
  define(global: number, fields: Field[]) {
    const local = this.local.size;
    this.local.set(global, { local, fields });
    this.bytes.push(0x40 | local, 0, 0, global & 0xff, global >> 8, fields.length);
    for (const [number, type] of fields) this.bytes.push(number, SIZE[type], type);
  }
  /** Writes one message; a missing or non-finite value is written as the type's invalid value. */
  write(global: number, values: (number | undefined)[]) {
    const def = this.local.get(global)!;
    this.bytes.push(def.local);
    def.fields.forEach(([, type], i) => {
      const raw = values[i], size = SIZE[type];
      const [min, max] = RANGE[type], value = raw === undefined || !Number.isFinite(raw) ? INVALID[type] : Math.max(min, Math.min(max, Math.round(raw)));
      for (let b = 0; b < size; b++) this.bytes.push((value >>> (8 * b)) & 0xff);
    });
  }
  finish(): Uint8Array<ArrayBuffer> {
    const header = new Uint8Array(14), view = new DataView(header.buffer);
    header[0] = 14; header[1] = 0x20;
    view.setUint16(2, 2170, true);
    view.setUint32(4, this.bytes.length, true);
    header.set([0x2e, 0x46, 0x49, 0x54], 8);
    view.setUint16(12, fitCrc(header, 0, 12), true);
    const out = new Uint8Array(new ArrayBuffer(14 + this.bytes.length + 2));
    out.set(header); out.set(this.bytes, 14);
    new DataView(out.buffer).setUint16(out.length - 2, fitCrc(out, 0, out.length - 2), true);
    return out;
  }
}

/** Seconds the ride clock ran: from each start to the next stop, the last span to the last sample. */
export function timerSeconds(events: RideTimerEvent[], lastSample: number): number {
  let total = 0, since: number | null = null;
  for (const e of events) {
    if (e.kind === "start" && since === null) since = e.t;
    else if (e.kind === "stop" && since !== null) { total += Math.max(0, e.t - since); since = null; }
  }
  if (since !== null) total += Math.max(0, lastSample - since);
  return total / 1000;
}

/** A FIT activity (virtual cycling) that Strava, Garmin Connect and TrainingPeaks import:
 *  one record per second, the pauses as timer events, one lap and one session. */
export function encodeFitActivity(ride: { samples: RideSample[]; events: RideTimerEvent[]; totals: RideTotals }): Uint8Array<ArrayBuffer> {
  const { samples, events, totals } = ride;
  if (!samples.length) throw new Error("Nothing recorded yet.");
  const first = samples[0].t, last = samples[samples.length - 1].t, geo = samples.some(s => s.lat !== undefined);
  const elapsed = (last - first) / 1000, timer = timerSeconds(events, last);
  let maxPower = 0, measured = false, cadSum = 0, cadCount = 0, maxCad = 0;
  for (const s of samples) {
    if (s.p !== undefined) { measured = true; maxPower = Math.max(maxPower, s.p); }
    if (s.c) { cadSum += s.c; cadCount++; maxCad = Math.max(maxCad, s.c); }
  }
  // Heart rate as the ride page has it: the moving seconds' mean, the highest held 5 s (a stop's 95 and
  // a dry strap's 2 s at 220 went to Garmin and TrainingPeaks as 145 and 220 for the page's 150, 150).
  // (No moving second with one, no heart rate at all, as the page shows none.)
  const hr = meanMax(samples, s => moving(s) ? s.hr : undefined), hrPeak = hr ? heldPeak(samples, s => s.hr) : null;
  // Power, work and calories only when watts were measured: a keyboard ride has none to report.
  // Its own measured seconds' (each a second, moving: a stop's, the keyboard's are out): the ride's
  // energy had the keyboard's game watts in it, and that went to Strava as work.
  let measuredJ = 0, measuredS = 0;
  for (const s of samples) if (s.p !== undefined && moving(s)) { measuredJ += s.p; measuredS++; }
  const avgSpeed = totals.time > 0 ? totals.distance / totals.time : 0, avgPower = measured && measuredS > 0 ? measuredJ / measuredS : undefined;
  // Calories as the ride estimated them (calories.ts: from power, or heart rate), none otherwise.
  const work = measured && measuredS > 0 ? measuredJ : undefined, calories = totals.kcal !== undefined && totals.kcal > 0 ? totals.kcal : undefined;
  const w = new FitWriter();

  w.define(FILE_ID, [[0, ENUM], [1, UINT16], [2, UINT16], [3, UINT32Z], [4, UINT32]]);
  w.write(FILE_ID, [4, DEVELOPMENT, 1, first % 0xfffffffe + 1, fitTime(first)]);

  w.define(EVENT, [[253, UINT32], [0, ENUM], [1, ENUM], [4, UINT8]]);
  const record: Field[] = [[253, UINT32], [2, UINT16], [3, UINT8], [4, UINT8], [5, UINT32], [6, UINT16], [7, UINT16]];
  if (geo) record.push([0, SINT32], [1, SINT32]);
  w.define(RECORD, record);
  // Timer events and records in time order; an event at a record's second goes first.
  const timeline = events.filter(e => e.t >= first && e.t <= last);
  if (!timeline.length || timeline[0].kind !== "start") timeline.unshift({ t: first, kind: "start" });
  let e = 0;
  for (const s of samples) {
    for (; e < timeline.length && timeline[e].t <= s.t; e++) w.write(EVENT, [fitTime(timeline[e].t), 0, timeline[e].kind === "start" ? 0 : 4, 0]);
    const values = [fitTime(s.t), (s.alt + 500) * 5, s.hr, s.c, s.d * 100, s.v * 1000, s.p];
    if (geo) values.push(s.lat === undefined ? undefined : semicircles(s.lat), s.lon === undefined ? undefined : semicircles(s.lon));
    w.write(RECORD, values);
  }
  w.write(EVENT, [fitTime(last), 0, 4, 0]);

  const summary = [fitTime(last), fitTime(first), elapsed * 1000, timer * 1000, totals.distance * 100, totals.climb, avgSpeed * 1000, totals.maxSpeed * 1000,
    avgPower, measured ? maxPower : undefined, hr?.mean, hrPeak ?? undefined, cadCount ? cadSum / cadCount : undefined, maxCad || undefined,
    calories, work, totals.time * 1000, CYCLING, VIRTUAL_ACTIVITY];
  const summaryFields = (ascent: number, avgSpeedN: number, maxSpeedN: number, avgPowerN: number, maxPowerN: number, avgHrN: number, maxHrN: number, avgCadN: number, maxCadN: number, work: number, moving: number, sport: number, subSport: number): Field[] =>
    [[253, UINT32], [2, UINT32], [7, UINT32], [8, UINT32], [9, UINT32], [ascent, UINT16], [avgSpeedN, UINT16], [maxSpeedN, UINT16], [avgPowerN, UINT16], [maxPowerN, UINT16],
      [avgHrN, UINT8], [maxHrN, UINT8], [avgCadN, UINT8], [maxCadN, UINT8], [11, UINT16], [work, UINT32], [moving, UINT32], [sport, ENUM], [subSport, ENUM], [0, ENUM], [1, ENUM], [254, UINT16]];

  w.define(LAP, [...summaryFields(21, 13, 14, 19, 20, 15, 16, 17, 18, 41, 52, 25, 39), [24, ENUM]]);
  w.write(LAP, [...summary, 9, 1, 0, 7]);
  w.define(SESSION, [...summaryFields(22, 14, 15, 20, 21, 16, 17, 18, 19, 48, 59, 5, 6), [25, UINT16], [26, UINT16], [28, ENUM]]);
  w.write(SESSION, [...summary, 8, 1, 0, 0, 1, 0]);
  w.define(ACTIVITY, [[253, UINT32], [0, UINT32], [1, UINT16], [2, ENUM], [3, ENUM], [4, ENUM], [5, UINT32]]);
  w.write(ACTIVITY, [fitTime(last), timer * 1000, 1, 0, 26, 1, fitTime(last) - new Date(last).getTimezoneOffset() * 60]);
  return w.finish();
}
