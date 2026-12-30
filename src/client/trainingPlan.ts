// The rider's training plan (shared/plans.ts): which, since when, and the sessions ridden to the end
// (a ramp test once its FTP is saved). Kept on this device and in the account's settings ("op:plan").
import { create } from "zustand";
import { PLANS, isPlanSession, planStart, planWeek, planWeekAt, type PlanId } from "@shared/plans";

const KEY = "op:plan";

export interface PlanState { plan: { id: PlanId; startedAt: number } | null; done: string[] }

/** A kept plan, if it is one (the settings come from storage and other devices). */
export function readPlanDoc(raw: string | null): PlanState {
  try {
    const v = JSON.parse(raw ?? "null");
    if (v && PLANS.some(p => p.id === v.id) && Number.isFinite(v.startedAt)) return { plan: { id: v.id, startedAt: v.startedAt }, done: Array.isArray(v.done) ? v.done.filter(isPlanSession).slice(0, 64) : [] };
  } catch { /* not a plan */ }
  return { plan: null, done: [] };
}

function keep(s: PlanState) {
  // A stopped plan is kept as "null", so stopping it reaches the account's other devices too.
  try { localStorage.setItem(KEY, s.plan ? JSON.stringify({ ...s.plan, done: s.done }) : "null"); } catch { /* this visit only */ }
}

export const useTrainingPlan = create<PlanState>(() => { try { return readPlanDoc(localStorage.getItem(KEY)); } catch { return { plan: null, done: [] }; } });

/** Starts a plan this week (a weekend start waits for Monday), none of it done. */
export function startPlan(id: PlanId) { const s = { plan: { id, startedAt: planStart() }, done: [] }; useTrainingPlan.setState(s); keep(s); }
export function stopPlan() { const s = { plan: null, done: [] }; useTrainingPlan.setState(s); keep(s); }

/** A plan session ridden to the end (the current plan's only). */
export function notePlanDone(id: string | null | undefined) {
  const s = useTrainingPlan.getState();
  if (!id || !s.plan || !id.startsWith(`plan-${s.plan.id}-`) || s.done.includes(id)) return;
  const next = { ...s, done: [...s.done, id] };
  useTrainingPlan.setState(next); keep(next);
}

/** Settings arriving from the account. */
export function applyPlanDoc(raw: string | null) { useTrainingPlan.setState(readPlanDoc(raw)); }

/** Where the rider is: the plan, this week's sessions, which are done, the next to ride, and
 *  whether the plan is over. */
export function planProgress(s: PlanState, now = Date.now()) {
  if (!s.plan) return null;
  const template = PLANS.find(p => p.id === s.plan!.id)!, at = planWeekAt(s.plan.id, s.plan.startedAt, now);
  const sessions = planWeek(s.plan.id, at.week), done = sessions.filter(id => s.done.includes(id));
  return { template, week: at.week, over: at.over, sessions, done, next: sessions.find(id => !s.done.includes(id)) ?? null, starts: s.plan.startedAt > now ? s.plan.startedAt : null };
}
