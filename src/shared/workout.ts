// Structured workouts: steps of target power as a share of the rider's FTP, read from Zwift .zwo,
// .erg and .mrc files or the built-in set, and where a ride is in one at any second. Worker-safe (no
// DOM): .zwo is parsed from its flat step elements.

export interface WorkoutStep {
  /** Seconds. */
  duration: number;
  /** Target at the step's start and end, as a share of FTP (a ramp when they differ). */
  from: number;
  to: number;
  /** No target: ride as you like (a free-ride block). */
  free?: boolean;
  /** Optional cadence to hold (rpm). */
  cadence?: number;
  /** The coach's words through the step (a .zwo's text events): shown from `at` seconds into it. */
  messages?: { at: number; text: string }[];
}

/** How long a step's message stays up (s), as Zwift shows its text events. */
export const MESSAGE_S = 10;
/** Messages a step keeps, and the longest one (characters). */
const MESSAGES_PER_STEP = 20, MESSAGE_CHARS = 160;
/** A step's messages made safe: text trimmed and capped, within the step, in order. */
function stepMessages(raw: unknown, duration: number): { at: number; text: string }[] | undefined {
  if (!Array.isArray(raw)) return undefined;
  const out = raw.flatMap((m: { at?: unknown; text?: unknown }) => { const at = Number(m?.at), text = typeof m?.text === "string" ? m.text.trim().slice(0, MESSAGE_CHARS) : ""; return at >= 0 && at < duration && text ? [{ at, text }] : []; })
    .sort((a, b) => a.at - b.at).slice(0, MESSAGES_PER_STEP);
  return out.length ? out : undefined;
}

export interface Workout { name: string; description?: string; steps: WorkoutStep[] }

export const workoutDuration = (w: Workout) => w.steps.reduce((t, s) => t + s.duration, 0);

/** A workout from elsewhere (a room's group workout) made safe to ride: steps of 1 s to 4 h, targets
 *  0-3 × FTP, at most 400; null when nothing rideable is left. */
export function sanitizeWorkout(x: unknown): Workout | null {
  const w = x as { name?: unknown; steps?: unknown } | null;
  if (!w || typeof w !== "object" || !Array.isArray(w.steps)) return null;
  const steps: WorkoutStep[] = [];
  for (const raw of w.steps.slice(0, 400) as Record<string, unknown>[]) {
    const duration = Number(raw?.duration), from = Number(raw?.from), to = Number(raw?.to ?? raw?.from), cadence = Number(raw?.cadence);
    if (!(duration >= 1 && duration <= 14400) || !(from >= 0 && from <= 3) || !(to >= 0 && to <= 3)) continue;
    const messages = stepMessages(raw.messages, duration);
    steps.push({ duration, from, to, ...(raw.free === true ? { free: true } : {}), ...(cadence > 0 && cadence < 200 ? { cadence } : {}), ...(messages ? { messages } : {}) });
  }
  return steps.length ? { name: typeof w.name === "string" && w.name.trim() ? w.name.slice(0, 80) : "Group workout", steps } : null;
}

/** Where the ride is at `seconds` into the workout: the step, its target in watts at this second
 *  (FTP × share × bias), the time left in it, the next step's target, and the step's message up now
 *  (for MESSAGE_S from its time); null once it is done. */
export function workoutAt(w: Workout, seconds: number, ftp: number, bias = 1): { index: number; step: WorkoutStep; watts: number | null; left: number; next: WorkoutStep | null; nextWatts: number | null; message: string | null } | null {
  let start = 0;
  for (let i = 0; i < w.steps.length; i++) {
    const step = w.steps[i], end = start + step.duration;
    if (seconds < end) {
      const k = step.duration > 0 ? (seconds - start) / step.duration : 0;
      const share = step.from + (step.to - step.from) * Math.max(0, Math.min(1, k));
      const next = w.steps[i + 1] ?? null;
      const into = seconds - start, message = step.messages?.findLast(m => m.at <= into && into < m.at + MESSAGE_S)?.text ?? null;
      return { index: i, step, watts: step.free ? null : Math.round(ftp * share * bias), left: end - seconds, next, nextWatts: next && !next.free ? Math.round(ftp * next.from * bias) : null, message };
    }
    start = end;
  }
  return null;
}

/** Seconds from the workout's start to where step `index` begins. */
export function stepStart(w: Workout, index: number): number {
  let t = 0;
  for (let i = 0; i < Math.min(index, w.steps.length); i++) t += w.steps[i].duration;
  return t;
}

const LIMIT_STEPS = 500, LIMIT_SECONDS = 8 * 3600;
function checked(w: Workout): Workout {
  if (!w.steps.length) throw new Error("This workout has no steps.");
  if (w.steps.length > LIMIT_STEPS || workoutDuration(w) > LIMIT_SECONDS) throw new Error("This workout is longer than 8 hours.");
  for (const s of w.steps) {
    if (!(s.duration > 0) || !Number.isFinite(s.from) || !Number.isFinite(s.to) || s.from < 0 || s.to < 0 || s.from > 4 || s.to > 4) throw new Error("A step in this workout has a duration or power that can't be ridden.");
    const messages = stepMessages(s.messages, s.duration);
    if (messages) s.messages = messages; else delete s.messages;
  }
  return w;
}

const attr = (attrs: string, name: string) => {
  const m = new RegExp(`\\b${name}\\s*=\\s*"([^"]*)"`, "i").exec(attrs) ?? new RegExp(`\\b${name}\\s*=\\s*'([^']*)'`, "i").exec(attrs);
  return m ? m[1] : undefined;
};
const num = (attrs: string, name: string) => { const v = attr(attrs, name); const n = v === undefined ? NaN : Number(v); return Number.isFinite(n) ? n : undefined; };
const text = (xml: string, tag: string) => { const m = new RegExp(`<${tag}>([\\s\\S]*?)</${tag}>`, "i").exec(xml); return m ? m[1].replace(/<!\[CDATA\[|\]\]>/g, "").trim() : undefined; };

/** Text of an XML attribute value: its entities read. */
const unescape = (v: string) => v.replace(/&(?:#(\d+)|#x([\da-f]+)|(amp|lt|gt|quot|apos));/gi, (_, d, h, n) => d ? String.fromCodePoint(Number(d)) : h ? String.fromCodePoint(parseInt(h, 16)) : ({ amp: "&", lt: "<", gt: ">", quot: '"', apos: "'" } as Record<string, string>)[n.toLowerCase()]);

/** A file's cadence to hold: whole rpm, a pedalled one (a "92.5" read 92.5 rpm; "250" nagged to spin up). */
const rpm = (v: number | undefined) => v !== undefined && v > 0 && v < 200 ? Math.round(v) : undefined;

/** A Zwift .zwo workout: its steps and their text events (the coach's words, timed from the start
 *  of the element they are in; an interval set's run across its repeats). */
export function parseZwo(xml: string): Workout {
  const name = text(xml, "name") || "Workout", description = text(xml, "description");
  if (/<sportType>\s*run\s*<\/sportType>/i.test(xml)) throw new Error("This is a running workout: OpenPack rides bikes.");
  const body = /<workout>([\s\S]*?)<\/workout>/i.exec(xml)?.[1];
  if (body === undefined) throw new Error("This isn't a .zwo workout (no <workout> section).");
  const steps: WorkoutStep[] = [];
  for (const m of body.matchAll(/<(SteadyState|SolidState|Warmup|Cooldown|Ramp|IntervalsT|FreeRide|MaxEffort)\b([^>]*?)(?:\/>|>([\s\S]*?)<\/\1\s*>)/gi)) {
    const kind = m[1].toLowerCase(), a = m[2], duration = num(a, "Duration") ?? 0, cadence = rpm(num(a, "Cadence"));
    // Its text events: seconds from the element's start, and the words.
    const events = [...(m[3] ?? "").matchAll(/<textevent\b([^>]*?)\/?>/gi)].flatMap(t => { const at = num(t[1], "timeoffset"), words = attr(t[1], "message"); return at !== undefined && words ? [{ at, text: unescape(words) }] : []; });
    const within = (from: number, length: number) => { const own = events.filter(e => e.at >= from && e.at < from + length).map(e => ({ at: e.at - from, text: e.text })); return own.length ? { messages: own } : {}; };
    const extra = { ...(cadence ? { cadence } : {}), ...within(0, duration) };
    if (kind === "steadystate" || kind === "solidstate") { const p = num(a, "Power") ?? num(a, "PowerLow") ?? 0; steps.push({ duration, from: p, to: p, ...extra }); }
    else if (kind === "warmup" || kind === "cooldown" || kind === "ramp") steps.push({ duration, from: num(a, "PowerLow") ?? 0, to: num(a, "PowerHigh") ?? 0, ...extra });
    else if (kind === "freeride" || kind === "maxeffort") steps.push({ duration, from: 0, to: 0, free: true, ...within(0, duration) });
    else if (kind === "intervalst") {
      const repeat = Math.max(1, Math.min(100, Math.round(num(a, "Repeat") ?? 1))), on = num(a, "OnDuration") ?? 0, off = num(a, "OffDuration") ?? 0;
      // A ramped interval (PowerOnLow → PowerOnHigh) rides as the ramp.
      const onFrom = num(a, "OnPower") ?? num(a, "PowerOnLow") ?? 0, onTo = num(a, "OnPower") ?? num(a, "PowerOnHigh") ?? onFrom;
      const offFrom = num(a, "OffPower") ?? num(a, "PowerOffLow") ?? 0, offTo = num(a, "OffPower") ?? num(a, "PowerOffHigh") ?? offFrom;
      const onCadence = rpm(num(a, "Cadence")), offCadence = rpm(num(a, "CadenceResting"));
      for (let i = 0; i < repeat; i++) {
        const t = i * (on + off);
        steps.push({ duration: on, from: onFrom, to: onTo, ...(onCadence ? { cadence: onCadence } : {}), ...within(t, on) });
        steps.push({ duration: off, from: offFrom, to: offTo, ...(offCadence ? { cadence: offCadence } : {}), ...within(t + on, off) });
      }
    }
  }
  return checked({ name, ...(description ? { description } : {}), steps });
}

/** An .erg (watts) or .mrc (percent of FTP) file: [COURSE DATA] as minute/target points; a point
 *  repeated at the same minute is a step, different targets between two minutes a ramp. */
export function parseErgMrc(textBody: string, ftp: number): Workout {
  const header = /\[COURSE HEADER\]([\s\S]*?)\[END COURSE HEADER\]/i.exec(textBody)?.[1] ?? "";
  const name = /DESCRIPTION\s*=\s*(.+)/i.exec(header)?.[1]?.trim() || /FILE NAME\s*=\s*(.+)/i.exec(header)?.[1]?.trim() || "Workout";
  const percent = /MINUTES\s+PERCENT/i.test(header) || /PERCENT/i.test(header.split(/\n/).find(l => /MINUTES/i.test(l)) ?? "");
  const data = /\[COURSE DATA\]([\s\S]*?)\[END COURSE DATA\]/i.exec(textBody)?.[1];
  if (!data) throw new Error("This isn't an .erg or .mrc workout (no [COURSE DATA]).");
  const points = data.split(/\r?\n/).map(l => l.trim().split(/\s+/).map(Number)).filter(p => p.length >= 2 && p.every(Number.isFinite)).map(([min, v]) => ({ t: min * 60, share: percent ? v / 100 : v / ftp }));
  const steps: WorkoutStep[] = [];
  for (let i = 0; i + 1 < points.length; i++) {
    const a = points[i], b = points[i + 1], duration = b.t - a.t;
    if (duration > 0) steps.push({ duration, from: a.share, to: b.share });
  }
  return checked({ name, steps });
}

/** A typed workout, in intervals.icu's builder syntax: step lines like `- 10m 90%`, `- 8m ramp 50-75%`,
 *  `- 5m 250w`, `- 30s free`, with an optional cadence (`90rpm`); a line ending in `3x` repeats the
 *  steps under it (to a blank line or the next heading); other lines are headings. */
export function parseTextWorkout(body: string, ftp: number, name = "Your workout"): Workout {
  const steps: WorkoutStep[] = [];
  let block: WorkoutStep[] = [], times = 1;
  const flush = () => { for (let i = 0; i < times; i++) steps.push(...block.map(s => ({ ...s }))); block = []; times = 1; };
  body.split(/\r?\n/).forEach((raw, lineIndex) => {
    const line = raw.trim();
    if (!line) { flush(); return; }
    if (!line.startsWith("-")) {
      flush();
      const repeat = /(\d{1,3})\s*x\s*$/i.exec(line);
      if (repeat) times = Math.max(1, Math.min(100, Number(repeat[1])));
      return;
    }
    const step = line.slice(1).trim().toLowerCase();
    const d = /^(?:(\d+(?:\.\d+)?)h)?\s*(?:(\d+(?:\.\d+)?)m(?:in)?(?![a-z]))?\s*(?:(\d+)s(?:ec)?)?(?=\s|$)/.exec(step);
    const duration = d ? Math.round((Number(d[1] ?? 0) * 3600) + (Number(d[2] ?? 0) * 60) + Number(d[3] ?? 0)) : 0;
    if (!duration) throw new Error(`Line ${lineIndex + 1}: start a step with its length, like "- 10m 90%".`);
    const rest = step.slice(d![0].length), cadence = /(\d{2,3})\s*rpm/.exec(rest);
    const extra = cadence ? { cadence: Number(cadence[1]) } : {};
    const percent = /(\d+(?:\.\d+)?)\s*(?:-\s*(\d+(?:\.\d+)?))?\s*%/.exec(rest), watts = /(\d+)\s*(?:-\s*(\d+))?\s*w\b/.exec(rest);
    if (percent) { const from = Number(percent[1]) / 100; block.push({ duration, from, to: percent[2] ? Number(percent[2]) / 100 : from, ...extra }); }
    else if (watts) { const from = Number(watts[1]) / ftp; block.push({ duration, from, to: watts[2] ? Number(watts[2]) / ftp : from, ...extra }); }
    else if (/\bfree(?:ride)?\b/.test(rest)) block.push({ duration, from: 0, to: 0, free: true, ...extra });
    else throw new Error(`Line ${lineIndex + 1}: give a target, like 90%, 250w or free.`);
  });
  flush();
  if (!steps.length) throw new Error("Type at least one step, like \"- 10m 90%\".");
  return checked({ name, steps });
}

/** Reads a workout file by its name's extension. */
export function parseWorkoutFile(fileName: string, body: string, ftp: number): Workout {
  if (/\.zwo$/i.test(fileName)) return parseZwo(body);
  if (/\.(erg|mrc)$/i.test(fileName)) return parseErgMrc(body, ftp);
  if (/\.txt$/i.test(fileName)) return parseTextWorkout(body, ftp, fileName.replace(/\.txt$/i, "").replace(/[_-]+/g, " ").slice(0, 60) || "Your workout");
  throw new Error("Choose a .zwo, .erg, .mrc or .txt workout file.");
}

const steady = (minutes: number, share: number): WorkoutStep => ({ duration: minutes * 60, from: share, to: share });
const ramp = (minutes: number, from: number, to: number): WorkoutStep => ({ duration: minutes * 60, from, to });
const repeat = (n: number, ...steps: WorkoutStep[]) => Array.from({ length: n }, () => steps).flat();
const secs = (seconds: number, share: number, cadence?: number): WorkoutStep => ({ duration: seconds, from: share, to: share, ...(cadence ? { cadence } : {}) });
/** A block the rider rides as they like (an all-out test, a sprint): the trainer gives their own feel
 *  back; words for it shown as it goes. */
const free = (seconds: number, ...messages: [number, string][]): WorkoutStep => ({ duration: seconds, from: 0, to: 0, free: true, ...(messages.length ? { messages: messages.map(([at, text]) => ({ at, text })) } : {}) });
const warm = (minutes: number, to = .75) => ramp(minutes, .45, to), cool = (minutes: number) => ramp(minutes, .6, .45);

/** The ramp test: +20 W a minute from half of FTP until the rider can't hold it; 75 % of the best
 *  minute is the new FTP (rampTestFtp). */
export const RAMP_TEST_ID = "ramp-test";
export function rampTest(ftp: number): Workout {
  const start = Math.max(80, Math.round(ftp * .5 / 10) * 10), steps: WorkoutStep[] = [steady(5, .45)];
  for (let w = start; w <= start + 20 * 40; w += 20) steps.push({ duration: 60, from: w / ftp, to: w / ftp });
  return { name: "Ramp test", description: "Five easy minutes, then 20 W more every minute until you can't hold it. Stop when you're done: your FTP is 75 % of your best minute, on a smart trainer or power meter.", steps };
}
export function rampTestFtp(bestMinuteWatts: number): number { return Math.round(bestMinuteWatts * FTP_TESTS[RAMP_TEST_ID].share); }

/** FTP tests: the window of measured power each takes its best of, and the share of it that is the
 *  FTP. The ramp test's best minute × 75 %; the 20-minute test's best 20 minutes × 95 % (Allen &
 *  Coggan's protocol, the rule the model's FTP keeps too), its window inside the 20 minutes ridden
 *  free (`inFree`: the warm-up's minutes aren't the test); the ramp's from its first ramp step
 *  (`fromStep`: not its easy warm-up). */
export const FTP_TESTS: Record<string, { seconds: number; share: number; inFree?: true; fromStep?: number }> = { [RAMP_TEST_ID]: { seconds: 60, share: .75, fromStep: 1 }, "ftp-test-20": { seconds: 1200, share: .95, inFree: true } };

/** Built-in workouts, by id. */
export const BUILT_IN: Record<string, Workout> = {
  "endurance-45": { name: "Endurance 45", description: "Steady zone 2: the base every plan builds on.", steps: [ramp(8, .45, .65), steady(30, .68), ramp(7, .6, .45)] },
  "sweet-spot-3x10": { name: "Sweet spot 3 × 10", description: "Three 10-minute blocks at 90 % of FTP.", steps: [ramp(10, .45, .75), ...repeat(3, steady(10, .9), steady(4, .55)), ramp(6, .6, .45)] },
  "threshold-2x20": { name: "Threshold 2 × 20", description: "Two 20-minute blocks just under FTP.", steps: [ramp(12, .45, .8), steady(20, .97), steady(8, .55), steady(20, .97), ramp(8, .6, .45)] },
  "vo2-5x3": { name: "VO₂ max 5 × 3", description: "Five hard 3-minute efforts at 118 %.", steps: [ramp(12, .45, .8), ...repeat(5, steady(3, 1.18), steady(3, .5)), ramp(8, .6, .45)] },
  "over-unders": { name: "Over-unders 3 × 9", description: "Alternate 1 minute at 105 % and 2 at 92 %, three times over.", steps: [ramp(10, .45, .8), ...repeat(3, ...repeat(3, steady(2, .92), steady(1, 1.05)), steady(5, .55)), ramp(6, .6, .45)] },
  "recovery-30": { name: "Recovery 30", description: "Easy spinning to recover.", steps: [steady(30, .5)] },
  // Endurance: zone 2 (56-75 % of FTP), the base of every plan.
  "endurance-60": { name: "Endurance 1 h", description: "An hour of steady zone 2.", steps: [warm(10, .65), steady(45, .68), cool(5)] },
  "endurance-90": { name: "Endurance 1 h 30", description: "Ninety minutes of steady zone 2: the long ride's base, indoors.", steps: [warm(10, .65), steady(75, .68), cool(5)] },
  "endurance-120": { name: "Endurance 2 h", description: "Two hours of steady zone 2: eat and drink as you go.", steps: [warm(10, .65), steady(105, .68), cool(5)] },
  "endurance-spinups": { name: "Endurance spin-ups", description: "Zone 2 with a minute at 110 rpm every 8: a faster, smoother pedal stroke.", steps: [warm(10, .65), ...repeat(5, steady(8, .66), { ...steady(1, .66), cadence: 110 }), cool(5)] },
  // Tempo (76-90 %) and sweet spot (88-94 %): long blocks just under threshold.
  "tempo-2x20": { name: "Tempo 2 × 20", description: "Two 20-minute blocks at 82 %: steady, hard enough to talk in bursts.", steps: [warm(10), steady(20, .82), steady(5, .55), steady(20, .82), cool(8)] },
  "sweet-spot-2x20": { name: "Sweet spot 2 × 20", description: "Two 20-minute blocks at 90 % of FTP.", steps: [warm(10), steady(20, .9), steady(5, .55), steady(20, .9), cool(8)] },
  "sweet-spot-3x15": { name: "Sweet spot 3 × 15", description: "Three 15-minute blocks at 90 % of FTP.", steps: [warm(10), ...repeat(3, steady(15, .9), steady(5, .55)), cool(5)] },
  "sweet-spot-4x12": { name: "Sweet spot 4 × 12", description: "Four 12-minute blocks at 92 % of FTP.", steps: [warm(10), ...repeat(4, steady(12, .92), steady(4, .55)), cool(6)] },
  // Threshold (95-105 %).
  "threshold-3x12": { name: "Threshold 3 × 12", description: "Three 12-minute blocks at FTP.", steps: [warm(12, .8), ...repeat(3, steady(12, 1), steady(5, .55)), cool(6)] },
  "threshold-4x10": { name: "Threshold 4 × 10", description: "Four 10-minute blocks at 98 % of FTP.", steps: [warm(12, .8), ...repeat(4, steady(10, .98), steady(4, .55)), cool(6)] },
  "threshold-5x8": { name: "Threshold 5 × 8", description: "Five 8-minute blocks at 102 % of FTP.", steps: [warm(12, .8), ...repeat(5, steady(8, 1.02), steady(3, .55)), cool(6)] },
  // VO₂ max (106-120 %).
  "vo2-4x4": { name: "VO₂ max 4 × 4", description: "Four 4-minute efforts at 112 %, 3 easy between (Helgerud's 4 × 4).", steps: [warm(12, .8), ...repeat(4, steady(4, 1.12), steady(3, .5)), cool(8)] },
  "vo2-5x4": { name: "VO₂ max 5 × 4", description: "Five 4-minute efforts at 110 %, 3 easy between.", steps: [warm(12, .8), ...repeat(5, steady(4, 1.1), steady(3, .5)), cool(8)] },
  "vo2-30-15": { name: "VO₂ max 30/15s", description: "Three sets of 13 × 30 s at 120 % and 15 s easy, 3 minutes between (Rønnestad's short intervals).", steps: [warm(12, .8), ...repeat(2, ...repeat(13, secs(30, 1.2), secs(15, .5)), steady(3, .5)), ...repeat(13, secs(30, 1.2), secs(15, .5)), cool(8)] },
  "vo2-40-20": { name: "VO₂ max 40/20s", description: "Two sets of 10 × 40 s at 120 % and 20 s easy, 5 minutes between.", steps: [warm(12, .8), ...repeat(10, secs(40, 1.2), secs(20, .5)), steady(5, .5), ...repeat(10, secs(40, 1.2), secs(20, .5)), cool(8)] },
  // Anaerobic capacity and sprints (over 120 %).
  // Torque (big gear, slow legs): strength on the bike, at threshold's watts.
  "torque-10x1": { name: "Torque 10 × 1 min", description: "Ten 1-minute efforts at 100 % of FTP at 50 rpm: a big gear and slow legs, strength on the bike. Two minutes easy between, at your own cadence.", steps: [warm(10), ...repeat(10, secs(60, 1, 50), secs(120, .55)), cool(5)] },
  "anaerobic-8x1": { name: "Anaerobic 8 × 1 min", description: "Eight 1-minute efforts at 130 %, 2 easy between.", steps: [warm(15, .8), ...repeat(8, steady(1, 1.3), steady(2, .5)), cool(8)] },
  "anaerobic-10x30": { name: "Anaerobic 10 × 30 s", description: "Ten 30-second efforts at 150 %, 90 s easy between.", steps: [warm(15, .8), ...repeat(10, secs(30, 1.5), secs(90, .5)), cool(8)] },
  "sprints-8x15": { name: "Sprints 8 × 15 s", description: "Eight 15-second sprints, all out in your own gears, nearly 4 minutes easy between.", steps: [warm(15, .8), ...repeat(8, free(15, [0, "Sprint: all out, 15 seconds"]), secs(225, .5)), cool(8)] },
  // Recovery.
  "recovery-45": { name: "Recovery 45", description: "Forty-five minutes of easy spinning.", steps: [steady(45, .5)] },
  "openers": { name: "Openers", description: "For the day before a race: three minutes at 110 %, three sprints, nothing long.", steps: [warm(15, .65), ...repeat(3, steady(1, 1.1), steady(2, .5)), ...repeat(3, free(15, [0, "Sprint: all out, 15 seconds"]), secs(105, .5)), cool(5)] },
  // Tests.
  "ftp-test-20": { name: "20-minute FTP test", description: "Allen & Coggan's: a warm-up with a 5-minute effort, then 20 minutes as hard as you can hold evenly (your own gears). Your FTP is 95 % of your best 20 minutes, on a smart trainer or power meter.", steps: [
    warm(20, .65), ...repeat(3, { ...steady(1, .9), cadence: 105 }, steady(1, .5)), steady(5, .5),
    free(300, [0, "Five minutes hard: clear the legs for the test"]), steady(10, .5),
    free(1200, [0, "Twenty minutes, as hard as you can hold evenly: start a little under, finish strong"], [600, "Halfway: hold it"], [900, "Five minutes left: empty it"]),
    cool(10)] },
  "cp-test-3-12": { name: "3 + 12 minute test", description: "Two all-out efforts, 3 and 12 minutes, half an hour apart: your fitness reads your critical power and W′ from them.", steps: [
    warm(15, .75), free(180, [0, "Three minutes all out: hard from the start, hold on at the end"]), steady(30, .5),
    free(720, [0, "Twelve minutes all out, as even as you can"], [600, "Two minutes left: empty it"]), cool(10)] },
};

/** A built-in by id (undefined for any other, "constructor" too: a link's id is anyone's text). */
export const builtIn = (id: string): Workout | undefined => Object.hasOwn(BUILT_IN, id) ? BUILT_IN[id] : undefined;

/** The built-ins as the home lists them: a chip a kind of work, and its workouts under it (short:
 *  the note says how long and how hard). The ramp test lives in Tests. */
export const WORKOUT_GROUPS: { label: string; workouts: { id: string; short: string }[] }[] = [
  { label: "Endurance", workouts: [{ id: "endurance-45", short: "45 min" }, { id: "endurance-60", short: "1 h" }, { id: "endurance-90", short: "1 h 30" }, { id: "endurance-120", short: "2 h" }, { id: "endurance-spinups", short: "Spin-ups" }] },
  { label: "Sweet spot", workouts: [{ id: "sweet-spot-3x10", short: "3 × 10" }, { id: "sweet-spot-2x20", short: "2 × 20" }, { id: "sweet-spot-3x15", short: "3 × 15" }, { id: "sweet-spot-4x12", short: "4 × 12" }, { id: "tempo-2x20", short: "Tempo 2 × 20" }] },
  { label: "Threshold", workouts: [{ id: "threshold-2x20", short: "2 × 20" }, { id: "threshold-3x12", short: "3 × 12" }, { id: "threshold-4x10", short: "4 × 10" }, { id: "threshold-5x8", short: "5 × 8" }, { id: "over-unders", short: "Over-unders" }, { id: "torque-10x1", short: "Torque" }] },
  { label: "VO₂ max", workouts: [{ id: "vo2-5x3", short: "5 × 3" }, { id: "vo2-4x4", short: "4 × 4" }, { id: "vo2-5x4", short: "5 × 4" }, { id: "vo2-30-15", short: "30/15s" }, { id: "vo2-40-20", short: "40/20s" }] },
  { label: "Anaerobic", workouts: [{ id: "anaerobic-8x1", short: "8 × 1 min" }, { id: "anaerobic-10x30", short: "10 × 30 s" }, { id: "sprints-8x15", short: "Sprints" }] },
  { label: "Recovery", workouts: [{ id: "recovery-30", short: "30 min" }, { id: "recovery-45", short: "45 min" }, { id: "openers", short: "Openers" }] },
  { label: "Tests", workouts: [{ id: RAMP_TEST_ID, short: "Ramp" }, { id: "ftp-test-20", short: "20 min" }, { id: "cp-test-3-12", short: "3 + 12 min" }] },
];
/** The group a workout id is in (undefined: none). */
export const workoutGroup = (id: string | null | undefined) => WORKOUT_GROUPS.find(g => g.workouts.some(w => w.id === id));
