// The race countdown's pace plan (@shared/pacePlan) for this rider: from their power model when
// their account has one, else from their FTP (rideCue.ts ftpLegs: CP taken as FTP, W′ 80 s of it); over the
// race's road from its start line, at the weight they race at. A line, or null: on the keyboard (the
// game's watts, not theirs to pace), or on a road with nothing to gain (under 5 s).
import { useEffect, useState } from "react";
import type { RaceView } from "@shared/protocol";
import { pacePlan, type PaceModel } from "@shared/pacePlan";
import { routeEnvironmentSamples } from "@shared/routeCurve";
import { BIKE, riderCdA } from "@shared/bikes";
import { getMap } from "./mapClient";
import { liveRef, useGame } from "./store";
import { useAccount } from "./account";
import { fetchFitness } from "./accountAnalysis";
import { ftpLegs } from "./rideCue";

const PLAN_MIN_GAIN_S = 5, PLAN_SHOW_W = 10;
let samples: { map: string; grades: number[]; headwinds: number[] } | null = null;

/** The race's road from station s0: grades and headwinds a sample apart, and the sample's length. */
function road(distanceM: number, s0: number) {
  const map = getMap();
  if (samples?.map !== map.meta.name) samples = { map: map.meta.name ?? "", ...routeEnvironmentSamples(map) };
  const count = samples.grades.length, closed = map.closed !== false, step = map.length / (closed ? count : Math.max(1, count - 1));
  const n = Math.max(1, Math.ceil(distanceM / step)), at = (i: number) => { const k = Math.floor(s0 / step) + i; return closed ? ((k % count) + count) % count : Math.min(count - 1, k); };
  return { grades: Array.from({ length: n }, (_, i) => samples!.grades[at(i)]), headwinds: Array.from({ length: n }, (_, i) => samples!.headwinds[at(i)]), step };
}

export function useRacePacePlan(race: RaceView | null, inIt: boolean, keyboard: boolean): string | null {
  const [line, setLine] = useState<string | null>(null), signedIn = useAccount(s => s.status === "signedIn");
  const id = race?.phase === "countdown" && inIt && !keyboard ? race.id : null;
  useEffect(() => {
    setLine(null);
    if (id === null || !race) return;
    let alive = true;
    void (async () => {
      const g = useGame.getState(), fitness = signedIn ? await fetchFitness().catch(() => null) : null;
      const fromModel = !!fitness?.model.ok;
      // No model and no FTP of the rider's own: no plan (from the 200 W default it said "from your FTP").
      if (!fromModel && !g.myFtpSet) return;
      const model: PaceModel = fromModel ? { cp: fitness!.model.cp, wPrime: fitness!.model.wPrime, pmax: fitness!.model.pmax, recovery: fitness!.recovery?.r } : ftpLegs(g.myFtp);
      // The race's road from its line (the gun lines everyone up there), at the weight raced at (the
      // week's highest, when the room holds the rider at it).
      const r = road(race.distance, Number.isFinite(race.startS) ? race.startS : liveRef.mySnap?.s ?? 0), kg = race.entrants.find(e => e.id === g.myId)?.kg ?? g.myWeightKg;
      // Off the first frames of the countdown: a long race's plan takes a moment.
      await new Promise(res => setTimeout(res, 50));
      if (!alive) return;
      const plan = pacePlan(r.grades, r.headwinds, r.step, kg + BIKE.bikeKg, riderCdA(kg), model);
      if (!plan || plan.evenS - plan.planS < PLAN_MIN_GAIN_S) return;
      const w = (x: number) => Math.round(x);
      const parts = [plan.climbW - plan.flatW >= PLAN_SHOW_W ? `${w(plan.climbW)} W up` : "", `${w(plan.flatW)} W on the flat`, plan.flatW - plan.descentW >= PLAN_SHOW_W ? `${w(plan.descentW)} W down` : ""].filter(Boolean);
      setLine(`Pace plan: ${parts.join(", ")}, about ${Math.round(plan.evenS - plan.planS)} s faster than an even ${w(plan.evenW)} W (from your ${fromModel ? "power model" : "FTP"}).`);
    })();
    return () => { alive = false; };
  }, [id, signedIn]);
  return line;
}
