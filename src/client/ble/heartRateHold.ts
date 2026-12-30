// Ride by heart rate: ERG holds the watts that keep the rider's heart at a target (Zone 2 made easy;
// TrainingPeaks Virtual and Biketerra have it, 47 votes asked TPV). A heart answers a change of effort
// over a minute or so, so the watts move slowly or they'd swing past it: 0.05 W a second for each beat
// off, at most half a watt a second up and a watt a second down (a heart well over its target comes
// down faster). No heart rate: the watts hold where they are.

/** A heart-rate target is one of these (bpm). */
export const HR_TARGET_MIN = 90, HR_TARGET_MAX = 200;
/** The watts it will ask for. */
export const HR_WATTS_MIN = 50, HR_WATTS_MAX = 600;

export class HeartRateHold {
  constructor(public watts: number) { this.watts = Math.max(HR_WATTS_MIN, Math.min(HR_WATTS_MAX, watts)); }
  /** `dt` seconds on: the watts for `hr` (undefined: no fresh reading) against `target`. */
  step(hr: number | undefined, target: number, dt: number): number {
    if (hr !== undefined && Number.isFinite(hr) && hr > 0 && dt > 0) {
      const rate = Math.max(-1, Math.min(.5, (target - hr) * .05));
      this.watts = Math.max(HR_WATTS_MIN, Math.min(HR_WATTS_MAX, this.watts + rate * dt));
    }
    return Math.round(this.watts);
  }
}
