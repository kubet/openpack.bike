// The ride's side of the home page's mode (ridePlan.ts): once the world is shown and the room has
// said hello, the workout (or the Work me out session) starts, the race is called (or joined, when
// one is counting down), the private room keeps its riders together; a ghost ride races your best
// here for this ride only.
import { useEffect, useRef, useState } from "react";
import { RAMP_TEST_ID, builtIn, parseWorkoutFile, rampTest, type Workout } from "@shared/workout";
import { isPlanSession, planSession } from "@shared/plans";
import { useGame } from "./store";
import { useLoading, selectReady } from "./loadingStore";
import { startWorkout } from "./workoutPlayer";
import { startWheel } from "./wheelGame";
import { coachWorkout, readCoachId } from "@shared/coachPlan";
import { localDay, plannedWorkouts } from "./account";
import { notePlannedWorkout } from "./rideRecorder";
import { readPlan, withoutPlan, type RidePlan } from "./ridePlan";
import { getMap } from "./mapClient";
import { notForTraining } from "./world/routeList";
import { listedGrades } from "@shared/routeStats";
import { raceNeedNow } from "./raceAccessState";

/** After the hello, the room's race (if any) has arrived; this leaves room for a slow link. */
const SETTLE_MS = 1200;

async function workoutFor(id: string, ftp: number): Promise<{ workout: Workout; planned?: string } | null> {
  if (id === RAMP_TEST_ID) return { workout: rampTest(ftp) };
  if (isPlanSession(id)) return { workout: planSession(id, ftp)! };
  const built = builtIn(id);
  if (built) return { workout: built };
  const plan = (await plannedWorkouts().catch(() => [])).find(p => `planned-${p.id}` === id);
  if (!plan) return null;
  try {
    const w = parseWorkoutFile(plan.filename, plan.file, ftp);
    // Only today's pairs the upload with its calendar entry (another day's would mark that day done).
    return { workout: { ...w, name: plan.name || w.name }, ...(plan.date.startsWith(localDay()) ? { planned: plan.id } : {}) };
  } catch { return null; }
}

export async function applyPlan(plan: RidePlan) {
  const g = useGame.getState();
  // Workouts and Work me out ride on training roads only (routeList.ts); the home page offers no other,
  // so a link asking for one on a hilly road rides free.
  if ((plan.mode === "workout" || plan.mode === "coach") && notForTraining({ length: getMap().length, ...listedGrades(getMap()) })) return;
  if (plan.mode === "workout" && plan.workout) {
    const found = await workoutFor(plan.workout, g.myFtp);
    if (!found) return;
    startWorkout(plan.workout, found.workout);
    if (found.planned) notePlannedWorkout(found.planned);
  } else if (plan.mode === "coach" && plan.coach) {
    // Work me out: the coach's session, ridden as its wind in smart gears when the trainer can; as
    // Hold the wheel, chasing the pace partner on the rider's own legs (wheelGame.ts).
    const c = readCoachId(plan.coach);
    if (c) { startWorkout(plan.coach, coachWorkout(c.goal, c.minutes), plan.wheel ? "chase" : "wind"); startWheel(!!plan.wheel); }
  } else if (plan.mode === "race" && plan.raceM && !raceNeedNow()) {
    const race = g.race;
    if (!race || race.phase === "done") g.raceAction("start", plan.raceM, plan.tt);
    else if (race.phase === "countdown" && !race.entrants.some(e => e.id === g.myId)) g.raceAction("join");
  } else if (plan.mode === "group" && plan.together) g.togetherAction(true);
}

export function useApplyRidePlan() {
  const [plan] = useState(() => readPlan(location.search));
  const ready = useLoading(selectReady), connected = useGame(s => s.connected && !!s.myId);
  const applied = useRef(false), timer = useRef<ReturnType<typeof setTimeout>>();
  // A ghost ride: your best ride here, for this ride; your own choice is back afterwards.
  useEffect(() => {
    if (plan?.mode !== "ghost") return;
    const before = useGame.getState().ghostChoice;
    useGame.setState({ ghostChoice: "best" });
    return () => useGame.setState({ ghostChoice: before });
  }, [plan]);
  useEffect(() => {
    if (!plan || applied.current || !ready || !connected) return;
    applied.current = true;
    // Out of the address: a reload (or the ride carried on) doesn't start it twice.
    history.replaceState(history.state, "", location.pathname + withoutPlan(location.search) + location.hash);
    timer.current = setTimeout(() => void applyPlan(plan), SETTLE_MS);
  }, [plan, ready, connected]);
  useEffect(() => () => clearTimeout(timer.current), []);
}
