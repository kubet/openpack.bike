/** Fire starts at this share of threshold, and is full at FULL (twice it: the keyboard attack is 2.2). */
const START = 1.12, FULL = 2;

/** The heat an effort makes, for the burning watts (PowerFire): 0 below START × threshold, 1 from FULL × threshold. */
export function fireHeat(powerW: number, thresholdW: number): number {
  const ratio = thresholdW > 0 ? powerW / thresholdW : 0;
  return Math.max(0, Math.min(1, (ratio - START) / (FULL - START)));
}
