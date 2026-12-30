// What stood out in a ride: the first lines of its analysis (ui/RideAnalysis.tsx). Only what the
// page's numbers don't already say: a best of the rider's own, their reserve above critical power
// run down or past what the model allows, their heart rate held steady or drifting against power.
// Each is computed from the analysis and the rider's power curves; when nothing stood out there
// are none (no filler). Words fixed here, numbers from the backend: nothing is generated.
import type { Fitness, RideAnalysisDoc } from "./accountAnalysis";

export interface Standout { key: string; text: string }

/** The longest first: a 20-minute best says more than a 5-second one. */
const BESTS: [number, string][] = [[3600, "1-hour"], [1200, "20-min"], [300, "5-min"], [60, "1-min"], [5, "5-sec"]];
/** Bests count once the curves hold this many analysed rides: a first ride beats nothing. */
export const STANDOUT_MIN_RIDES = 3;

const clock = (s: number) => { const t = Math.round(s), h = Math.floor(t / 3600), m = Math.floor(t / 60) % 60, sec = t % 60; return h ? `${h}:${String(m).padStart(2, "0")}:${String(sec).padStart(2, "0")}` : `${m}:${String(sec).padStart(2, "0")}`; };

export function standouts(a: RideAnalysisDoc, rideId: string, fitness: Fitness | null): Standout[] {
  const out: Standout[] = [];
  const efforts = new Map((a.efforts ?? []).map(e => [e.s, e]));
  // "Your best" needs rides with power to be best among (keyboard rides have no curve).
  if (fitness && (fitness.powerRides ?? fitness.rides) >= STANDOUT_MIN_RIDES) {
    const holds = (curve: Fitness["curveAll"], s: number) => curve.some(p => p.s === s && p.ride === rideId);
    const ever: string[] = [], recent: string[] = [];
    for (const [s, label] of BESTS) {
      const e = efforts.get(s);
      if (!e) continue;
      if (holds(fitness.curveAll, s)) ever.push(`${label} ${Math.round(e.w)} W`);
      else if (holds(fitness.curve90, s)) recent.push(`${label} ${Math.round(e.w)} W`);
    }
    if (ever.length) out.push({ key: "best-ever", text: `Your best ever: ${ever.slice(0, 3).join(", ")}.` });
    if (recent.length) out.push({ key: "best-90", text: `Your best in 90 days: ${recent.slice(0, 3).join(", ")}.` });
  }
  const w = a.wbal;
  if (w && w.source === "model" && w.wPrime > 0) {
    if (w.breach) out.push({ key: "wbal", text: `Past your modelled W′ at ${clock(w.minAt)}: the model may underrate you.` });
    else if (w.min / w.wPrime <= 0.25) out.push({ key: "wbal", text: `W′, your reserve above critical power, down to ${Math.round(w.min / w.wPrime * 100)}% at ${clock(w.minAt)}.` });
  }
  const d = a.summary.hr?.decoupling;
  if (d?.applies) out.push(d.pct <= 5
    ? { key: "decoupling", text: `Heart rate held steady against power: decoupling ${d.pct.toFixed(1)}%, under the 5% line.` }
    : { key: "decoupling", text: `Heart rate drifted up against power: decoupling ${d.pct.toFixed(1)}%, over the 5% line, so this pace is past your aerobic endurance for now.` });
  return out.slice(0, 3);
}
