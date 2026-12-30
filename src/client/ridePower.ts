// What a ride's average power is, said alike wherever it shows (the summary, the pause menu, the
// HUD's rows): a measured ride's (MEASURED_TIME_SHARE of its pedalled seconds on a trainer or power
// meter, as the summary's verdict and the account count one) from its measured seconds alone (the keyboard's watts in it went into
// its "Avg power" and the FIT's work, to Strava); any other ride's whole, called what it was.
export type PowerKind = "measured" | "mixed" | "estimated" | "keyboard";
export const POWER_WORDS: Record<PowerKind, string> = { measured: "Avg power", mixed: "Mixed power", estimated: "Est. power", keyboard: "Keyboard power" };
export const MEASURED_TIME_SHARE = .9;

/** `measuredTime`/`measuredEnergy`: the moving seconds on measured power and their work (a ride
 *  saved before these were kept: all of it, as it was said); `pedalledTime`/`trainerPedalledTime`:
 *  the seconds with any power, and those of them on a trainer or power meter (the share that makes
 *  a ride measured: a descent rolled on the keyboard is no keyboard power, a trainer's coasting no
 *  measured riding). A ride saved before those were kept: its moving seconds less `unpoweredTime`
 *  (the power signal lost). `estimated`: its power was a basic trainer's guess from wheel speed. */
export function ridePower(r: { time: number; energy: number; measuredTime?: number; measuredEnergy?: number; unpoweredTime?: number; pedalledTime?: number; trainerPedalledTime?: number }, estimated: boolean): { kind: PowerKind; watts: number; joules: number } {
  const time = r.measuredTime ?? r.time, energy = r.measuredEnergy ?? r.energy;
  if (!(r.time > 0)) return { kind: estimated ? "estimated" : "measured", watts: 0, joules: 0 };
  const share = r.pedalledTime !== undefined ? (r.trainerPedalledTime ?? 0) >= MEASURED_TIME_SHARE * r.pedalledTime : time >= MEASURED_TIME_SHARE * (r.time - (r.unpoweredTime ?? 0));
  if (time > 0 && share) return { kind: "measured", watts: energy / time, joules: energy };
  return { kind: time > 0 ? "mixed" : estimated ? "estimated" : "keyboard", watts: r.energy / r.time, joules: r.energy };
}
