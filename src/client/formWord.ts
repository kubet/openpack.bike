/** What today's form (fitness − fatigue) means, in a word. */
export function formWord(tsb: number): string {
  // (The number as shown, rounded: 15.3 read "+15 Fresh" and 15 "+15 Rested".)
  const t = Math.round(tsb);
  return t > 15 ? "Fresh" : t > 5 ? "Rested" : t >= -10 ? "Steady" : t >= -30 ? "Training hard" : "Overreaching";
}
