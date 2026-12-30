// A workout typed in plain words ("10 min warm up, 3x8 at threshold with 4 easy between, cool down
// 5") read into the builder syntax parseTextWorkout rides (workout.ts), shown to the rider to check
// before riding. A fixed table turns intensity words into a share of FTP; a phrase it doesn't know
// is returned as unknown (a paid rider's Jev reads it into one of INTENSITIES, never a number).

/** The zones a phrase can mean, and the share of FTP each rides at (Coggan's, mid-zone). */
export const INTENSITIES = { recovery: 50, endurance: 65, tempo: 83, sweetspot: 90, threshold: 98, vo2max: 115, anaerobic: 135, sprint: 150 } as const;
export type Intensity = keyof typeof INTENSITIES;

const WORDS: [RegExp, Intensity][] = [
  [/\b(sweet\s*spot|ss)\b/, "sweetspot"],
  [/\b(vo2\s*(max)?|v02|z(one)?\s*5|max(imal)? aerobic)\b/, "vo2max"],
  [/\b(anaerobic|z(one)?\s*6)\b/, "anaerobic"],
  [/\b(sprints?|all[\s-]?out|max(imal)?|flat[\s-]?out|z(one)?\s*7)\b/, "sprint"],
  [/\b(threshold|ftp|lt|z(one)?\s*4|race pace|hard)\b/, "threshold"],
  [/\b(tempo|z(one)?\s*3|moderate)\b/, "tempo"],
  [/\b(endurance|z(one)?\s*2|aerobic|base|steady)\b/, "endurance"],
  [/\b(recovery|recover|easy|rest|off|z(one)?\s*1|spin|soft)\b/, "recovery"],
];

const UNIT = String.raw`(h|hrs?|hours?|m|mins?|minutes?|'|s|secs?|seconds?)`;
const DURATION = new RegExp(String.raw`(\d+(?:\.\d+)?)\s*-?\s*${UNIT}(?![a-z])`);
const REPEAT = new RegExp(String.raw`(\d{1,2})\s*x\s*(\d+(?:\.\d+)?)\s*${UNIT}?(?![a-z])`);
const RECOVERY = new RegExp(String.raw`(\d+(?:\.\d+)?)\s*-?\s*${UNIT}?\s*(?:of\s+)?(?:easy|rest|recovery|recover|off|spin)(?:\s+(?:between|in between|after each))?`);

const seconds = (n: string, unit = "m") => Math.round(Number(n) * (/^h/.test(unit) ? 3600 : /^s/.test(unit) ? 1 : 60));
const length = (s: number) => s % 60 ? (s >= 60 ? `${Math.floor(s / 60)}m${s % 60}s` : `${s}s`) : `${s / 60}m`;

/** The intensity a clause names: a number it gives (90%, 250 W), else the table's word; null and
 *  the leftover phrase when it names one the table doesn't know; none: no intensity at all. */
function intensity(clause: string, known: Record<string, Intensity>): { target: string } | { unknown: string } | null {
  const pct = /(\d+(?:\.\d+)?)\s*(?:-\s*(\d+(?:\.\d+)?))?\s*%/.exec(clause), watts = /(\d+)\s*(?:-\s*(\d+))?\s*w(?:atts)?\b/.exec(clause);
  if (pct) return { target: pct[2] ? `${pct[1]}-${pct[2]}%` : `${pct[1]}%` };
  if (watts) return { target: watts[2] ? `${watts[1]}-${watts[2]}w` : `${watts[1]}w` };
  for (const [re, zone] of WORDS) if (re.test(clause)) return { target: `${INTENSITIES[zone]}%` };
  const phrase = clause.replace(new RegExp(REPEAT.source, "g"), " ").replace(new RegExp(DURATION.source, "g"), " ")
    .replace(/\b(at|@|of|for|with|in|the|a|an|and|each|on|min|mins|minutes?|intervals?|efforts?|reps?|sets?|blocks?|total)\b/g, " ").replace(/[^a-z0-9 ]/g, " ").replace(/\s+/g, " ").trim();
  if (!phrase) return null;
  if (known[phrase]) return { target: `${INTENSITIES[known[phrase]]}%` };
  return { unknown: phrase };
}

export type PlainWorkout = { text: string; seconds: number } | { unknown: string[] } | { error: string };

/** Reads plain words into the builder syntax. `known`: phrases already read (Jev's), by phrase. */
export function readPlainWorkout(input: string, known: Record<string, Intensity> = {}): PlainWorkout {
  const clauses = input.toLowerCase().replace(/×/g, "x").replace(/[’′]/g, "'").split(/[,;\n]|\.(?:\s|$)|\bthen\b|\band\b(?=\s+(?:a\s+)?(?:\d|warm|cool))/).map(c => c.trim()).filter(Boolean);
  if (!clauses.length) return { error: "Type a workout, like \"10 min warm up, 3x8 at threshold, 4 easy between\"." };
  const blocks: { name: string; times: number; steps: string[]; seconds: number }[] = [], unknown = new Set<string>();
  let total = 0, afterSet = false;
  for (const clause of clauses) {
    const wasAfterSet = afterSet;
    afterSet = false;
    const repeat = REPEAT.exec(clause), duration = DURATION.exec(clause);
    if (/warm[\s-]?up|\bwu\b/.test(clause)) {
      const s = duration ? seconds(duration[1], duration[2]) : 600;
      blocks.push({ name: "Warmup", times: 1, steps: [`- ${length(s)} ramp 50-75%`], seconds: s });
    } else if (/cool[\s-]?down|warm[\s-]?down|\bcd\b/.test(clause)) {
      const s = duration ? seconds(duration[1], duration[2]) : 300;
      blocks.push({ name: "Cooldown", times: 1, steps: [`- ${length(s)} ramp 65-45%`], seconds: s });
    } else if (repeat) {
      const times = Number(repeat[1]), on = seconds(repeat[2], repeat[3] ?? (Number(repeat[2]) >= 10 && !repeat[3] ? "m" : "m"));
      const rec = RECOVERY.exec(clause.slice(repeat.index + repeat[0].length));
      const rest = clause.slice(0, repeat.index) + " " + clause.slice(repeat.index + repeat[0].length).replace(rec?.[0] ?? "\u0000", " ");
      const what = intensity(rest, known);
      if (!what) return { error: `Say how hard "${clause}" is, like "at threshold" or "at 105%".` };
      afterSet = !RECOVERY.test(clause.slice(repeat.index + repeat[0].length));
      if ("unknown" in what) { unknown.add(what.unknown); continue; }
      const off = rec ? seconds(rec[1], rec[2] ?? "m") : 0;
      blocks.push({ name: "Main set", times, steps: [`- ${length(on)} ${what.target}`, ...(off ? [`- ${length(off)} 50%`] : [])], seconds: times * (on + off) });
    } else if (RECOVERY.test(clause) && wasAfterSet) {
      // "4 easy between": the recovery of the set before it (one still to be read gets it then).
      const rec = RECOVERY.exec(clause)!, off = seconds(rec[1], rec[2] ?? "m"), b = blocks.at(-1);
      if (unknown.size) continue;
      b!.steps.push(`- ${length(off)} 50%`); b!.seconds += b!.times * off;
    } else if (duration) {
      const s = seconds(duration[1], duration[2]), what = intensity(clause, known);
      if (!what) { total = s; continue; } // "40 min" alone: the whole workout's length.
      if ("unknown" in what) { unknown.add(what.unknown); continue; }
      blocks.push({ name: "Steady", times: 1, steps: [`- ${length(s)} ${what.target}`], seconds: s });
    } else return { error: `Give "${clause}" a length, like "20 min".` };
  }
  if (unknown.size) return { unknown: [...unknown] };
  if (!blocks.length) return { error: "Type at least one step, like \"20 min at tempo\"." };
  // A whole length asked for: what's left warms up (up to 10 minutes), then cools down, where those
  // weren't said.
  let sum = blocks.reduce((t, b) => t + b.seconds, 0);
  const left = Math.floor((total - sum) / 60) * 60;
  if (total && left >= 120) {
    const warm = !blocks.some(b => b.name === "Warmup"), cool = !blocks.some(b => b.name === "Cooldown");
    const w = warm ? (cool ? Math.min(left, 600) : left) : 0, c = cool ? left - w : 0;
    if (w) blocks.unshift({ name: "Warmup", times: 1, steps: [`- ${length(w)} ramp 50-75%`], seconds: w });
    if (c) blocks.push({ name: "Cooldown", times: 1, steps: [`- ${length(c)} ramp 65-45%`], seconds: c });
    sum += w + c;
  }
  return { text: blocks.map(b => `${b.name}${b.times > 1 ? ` ${b.times}x` : ""}\n${b.steps.join("\n")}`).join("\n\n"), seconds: sum };
}
