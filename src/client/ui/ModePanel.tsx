// The home page's modes (ridePlan.ts): tabs in the mode card under the route's, and under them the
// chosen mode's few choices (Work me out: a time, a feel, and what it needs). Signed in, a group ride also lists the friends riding now, to join.
import { mergeRides, todayPick, type TodayPick } from "../todayPick";
import { fetchTodayRides } from "../accountAnalysis";
import { readRideLog, type LoggedRide } from "../world/rideLog";
import { dayKey, pickPref, readFlatDays, readPickDay, setFlatToday, writePickDay } from "../todayPickState";
import { useEffect, useMemo, useState } from "react";
import { RAMP_TEST_ID, WORKOUT_GROUPS, builtIn, rampTest, workoutDuration, workoutGroup } from "@shared/workout";
import { fmtGap, useUnits, speed as toSpeed, speedUnit } from "../units";
import { WARN_M, WARN_S } from "../wheelGame";
import { useGame } from "../store";
import { GROUP_NEEDS_ACCOUNT, isCustomRoute } from "@shared/protocol";
import { friendList, joinable, localDay, plannedWorkouts, useAccount, type Friend, type PlannedWorkout } from "../account";
import { listSavedRides, ridesToRace } from "../world/savedRides";
import { RIDE_MODES, raceDistances, raceOption, useRidePlan } from "../ridePlan";
import { COACH_GOALS, COACH_MINUTES, coachId, readCoachId, type CoachGoal, type CoachMinutes } from "@shared/coachPlan";
import { useSensors } from "../ble/state";
import { PLANS, isPlanSession, isRampTest, planSession, type PlanId } from "@shared/plans";
import { planProgress, startPlan, stopPlan, useTrainingPlan } from "../trainingPlan";
import { ScheduleLater, ScheduledRides, canSchedule, useScheduledRides } from "./EventList";
import type { RideEvent } from "../events";
import { ModeGlyph } from "./ModeGlyph";
import { RACE_NEED_TEXT } from "../raceAccess";
import { useRaceNeed } from "../raceAccessState";

export function ModeTabs() {
  const mode = useRidePlan(s => s.mode), setPlan = useRidePlan(s => s.setPlan);
  return <div className="op-modes" role="tablist" aria-label="Mode">
    {RIDE_MODES.map(m => <button key={m.id} type="button" role="tab" aria-selected={mode === m.id} data-mode={m.id} onClick={() => setPlan({ mode: m.id })}><ModeGlyph mode={m.id} /><span>{m.label}</span></button>)}
  </div>;
}

/** The race lengths offered on this route, and the chosen one (raceOption; the first when the choice doesn't fit it). */
export function useRaceLength(length: number | undefined, closed: boolean) {
  const units = useUnits(s => s.units), raceM = useRidePlan(s => s.raceM);
  const options = useMemo(() => length ? raceDistances(length, closed, units) : [], [length, closed, units]);
  return { options, chosen: raceOption(options, raceM, length ?? 0, closed)?.m ?? options[0]?.m };
}

/** Scheduled rides on the Race and Group tabs (EventList): a route's title, into a ride's room, and
 *  the one a shared link points at. */
/** `routeOf`: a listed route's length and whether it's a loop (a scheduled race's length said from its laps). */
export interface ModeEvents { titleOf: (map: string) => string; routeOf: (map: string) => { length: number; closed: boolean } | undefined; ride: (e: RideEvent) => void; focus: RideEvent | null }

/** `route`: the selected route's name and length; `closed`: a loop; `invite`: the group ride's link;
 *  `join`: ride next to a friend; `events`: scheduled rides. */
export function ModeDetail({ route, closed, invite, join, events }: { route?: { name: string; length: number }; closed: boolean; invite: string; join: (f: Friend) => void; events: ModeEvents }) {
  const plan = useRidePlan(), mode = plan.mode;
  return <div className="op-mode op-card" data-mode={mode} aria-live="polite">
    {mode === "free" && <FreeChoice />}
    {mode === "workout" && <WorkoutChoice />}
    {mode === "coach" && <CoachChoice />}
    {mode === "race" && <RaceChoice route={route} closed={closed} events={events} />}
    {mode === "group" && <GroupChoice route={route?.name} invite={invite} join={join} events={events} />}
    {mode === "ghost" && <GhostChoice route={route} />}
  </div>;
}

/** Free ride: the public road, nothing to choose or read (the pack's level stays the ride menu's
 *  "Pack riders"): the panel is its mode row alone. */
function FreeChoice() {
  return null;
}

function WorkoutChoice() {
  const { workout, setPlan } = useRidePlan(), ftp = useGame(s => s.myFtp), ftpSet = useGame(s => s.myFtpSet), signedIn = useAccount(s => s.status === "signedIn");
  const [planned, setPlanned] = useState<PlannedWorkout[]>([]), today = localDay(), [choosing, setChoosing] = useState(false);
  const training = useTrainingPlan(), progress = planProgress(training);
  useEffect(() => { if (!signedIn) return; let live = true; plannedWorkouts().then(w => { if (live) setPlanned(w); }).catch(() => {}); return () => { live = false; }; }, [signedIn]);
  // On a plan, its next session is chosen (unless one of this week's already is); with none (stopped,
  // or over), a plan's session isn't left chosen.
  useEffect(() => {
    if (progress && !progress.over && progress.next) { if (!progress.sessions.includes(workout ?? "")) setPlan({ workout: progress.next }); }
    else if (isPlanSession(workout)) setPlan({ workout: "endurance-45" });
  }, [progress?.next, progress?.over, training.plan]);
  const id = workout ?? "endurance-45", built = builtIn(id), plan = planned.find(p => `planned-${p.id}` === id), session = isPlanSession(id) ? planSession(id, ftp) : null;
  useEffect(() => { if (!workout) setPlan({ workout: id }); }, [workout]);
  const about = built ? `${built.description} ${Math.round(workoutDuration(built) / 60)} min.` : session ? `${session.description}${isRampTest(id) ? "" : ` ${Math.round(workoutDuration(session) / 60)} min.`}` : id === RAMP_TEST_ID ? rampTest(ftp).description : plan ? `${plan.date.startsWith(today) ? "Today" : "This week"} on intervals.icu.` : "";
  const where = progress && (progress.over ? `${progress.template.name}: done. Choose your next plan. ` : `${progress.template.name} · week ${progress.week} of ${progress.template.weeks} · ${progress.done.length} of ${progress.sessions.length} done${progress.starts ? `, from ${new Date(progress.starts).toLocaleDateString(undefined, { weekday: "long" })}` : ""}. `);
  if (choosing) return <PlanChooser close={() => setChoosing(false)} />;
  // Chosen as Work me out's are, from chips (the owner's: no drop-down): the plan's week first, then
  // the week from intervals.icu, then the workouts every rider has, a chip a kind of work and its
  // workouts under it, and Plans….
  const chip = (key: string, label: string, done = false) => <button key={key} type="button" role="radio" aria-checked={id === key} onClick={() => setPlan({ workout: key })}>{done ? "✓ " : ""}{label}</button>;
  const group = workoutGroup(id);
  return <>
    {progress && !progress.over && <div className="op-mode-chips" role="radiogroup" aria-label={`${progress.template.name} · week ${progress.week}`}>
      {progress.sessions.map(s => chip(s, planSession(s, ftp)!.name.replace(/^Week \d+ · /, ""), progress.done.includes(s)))}
    </div>}
    {planned.length > 0 && <div className="op-mode-chips" role="radiogroup" aria-label="intervals.icu">
      {planned.map(p => chip(`planned-${p.id}`, `${p.date.startsWith(today) ? "Today" : new Date(p.date).toLocaleDateString(undefined, { weekday: "short" })} · ${p.name || "Planned workout"}`))}
    </div>}
    <div className="op-mode-row">
      <div className="op-mode-chips op-mode-kinds" role="radiogroup" aria-label="Workout">
        {WORKOUT_GROUPS.map(g => <button key={g.label} type="button" role="radio" aria-checked={g === group} onClick={() => { if (g !== group) setPlan({ workout: g.workouts[0].id }); }}>{g.label}</button>)}
      </div>
      <button type="button" className="setup-text-button op-mode-later" aria-expanded={false} onClick={() => setChoosing(true)}>Plans…</button>
    </div>
    {/* Its workouts named short ("2 × 20", not "Threshold 2 × 20": the note under them says how long and how hard). */}
    {group && <div className="op-mode-chips" role="radiogroup" aria-label={group.label}>{group.workouts.map(w => chip(w.id, w.short))}</div>}
    <p className="op-mode-note">{where}{about}{session ? "" : ` Targets from ${ftpSet ? "your FTP" : "the default FTP"} of ${ftp} W: a smart trainer holds them, without one you chase a pace partner.`}</p>
  </>;
}

/** Choosing a plan (in place of the workout's choice, so the tab keeps its height). */
function PlanChooser({ close }: { close: () => void }) {
  const current = useTrainingPlan(s => s.plan), [pick, setPick] = useState<PlanId>(current?.id ?? "ftp"), chosen = PLANS.find(p => p.id === pick)!;
  return <>
    <div className="op-mode-chips" role="radiogroup" aria-label="Plan">
      {PLANS.map(p => <button key={p.id} type="button" role="radio" aria-checked={p.id === pick} onClick={() => setPick(p.id)}>{p.name}</button>)}
      <button type="button" className="op-mode-button" onClick={() => { startPlan(pick); close(); }}>{current?.id === pick ? "Start again" : "Start"}</button>
      <button type="button" className="setup-text-button" aria-expanded={true} onClick={close}>Cancel</button>
    </div>
    <p className="op-mode-note">{chosen.about} Each week's sessions show first under Workout, the next one chosen.{current && <> <button type="button" className="setup-text-button op-plan-stop" onClick={() => { stopPlan(); close(); }}>Stop my plan</button></>}</p>
  </>;
}

/** Work me out: a time and a feel; the coach shapes the session to the rider as it goes. */
/** The companion's pick (todayPick.ts; research/today-surface.md): the chips start on it and the
 *  mode's note says why, in place of the session's own words. One pick a day (todayPickState.ts),
 *  made again when what it is made from changes: the rides (a ride saved here, the account's rides
 *  from every device coming in: GET /me/today), the rider's word on their legs, a strap paired. A
 *  signed-in rider's pick from all their rides stands over this browser's own until a newer ride
 *  is saved here. The rider's own change today wins for the rest of the day; off or paused (Rider
 *  & bike), the chips keep the rider's last choice as before. The first time a day the pick moves
 *  the chips, the ones that moved light up once. */
let todaysPick: { pick: TodayPick; id: string; account: boolean; rides: LoggedRide[] } | null = null;

/** What a pick was made from, in a few characters: the measured rides (when each ended, how long,
 *  its session and NP). */
function ridesKey(rides: readonly LoggedRide[]): string {
  let h = 5381;
  for (const r of rides.filter(r => (r.measured ?? 0) >= .5).map(r => `${Math.round(r.at / 6e4)}:${Math.round(r.time)}:${r.session ?? ""}:${Math.round(r.np ?? 0)}`).sort().join("|")) h = (h * 33 + r.charCodeAt(0)) | 0;
  return (h >>> 0).toString(36);
}

function CoachChoice() {
  const { coach, wheel, setPlan } = useRidePlan(), chosen = readCoachId(coach) ?? { goal: "hard" as CoachGoal, minutes: 30 as CoachMinutes };
  const ftp = useGame(g => g.myFtp), signedIn = useAccount(a => a.status === "signedIn"), [, redraw] = useState(0), units = useUnits(s => s.units);
  const [moved, setMoved] = useState<{ goal: boolean; minutes: boolean } | null>(null);
  /** Today's pick from these rides (`account`: with the account's): the day's own while what it was
   *  made from stands, else made again. */
  const pickFrom = (rides: LoggedRide[], account: boolean) => {
    const now = Date.now(), latest = rides.reduce((m, r) => Math.max(m, (r.measured ?? 0) >= .5 ? r.at : 0), 0), day = readPickDay(now);
    const flatDays = readFlatDays(), flat = flatDays.includes(dayKey(now)), strap = !!useSensors.getState().sources.hr, key = ridesKey(rides);
    if (day && !!day.flat === flat && !!day.strap === strap && (day.key === key || (!account && day.account && latest <= day.latest))) return { pick: day.pick, chosen: day.chosen, fresh: false };
    const pick = todayPick(rides, now, ftp, strap, 0, flatDays);
    writePickDay({ day: dayKey(now), latest, key, pick, ...(day?.chosen ? { chosen: day.chosen } : {}), ...(flat ? { flat } : {}), ...(strap ? { strap } : {}), ...(account ? { account } : {}) });
    return { pick, chosen: day?.chosen, fresh: !day };
  };
  const apply = (rides: LoggedRide[], account: boolean) => {
    const { pick, chosen: own, fresh } = pickFrom(rides, account), id = coachId(pick.goal, pick.minutes), before = readCoachId(useRidePlan.getState().coach);
    todaysPick = { pick, id, account, rides };
    if (own) { setPlan({ coach: own }); return; }
    if (fresh && before && (before.goal !== pick.goal || before.minutes !== pick.minutes)) { setMoved({ goal: before.goal !== pick.goal, minutes: before.minutes !== pick.minutes }); setTimeout(() => setMoved(null), 1600); }
    setPlan({ coach: id });
  };
  // Each time the tab shows (back from a ride, a new day): the pick from this browser's rides, then
  // a signed-in rider's from all of theirs.
  useEffect(() => { if (pickPref() === "on") apply(readRideLog(), false); }, []);
  useEffect(() => { if (!readCoachId(coach)) setPlan({ coach: coachId(chosen.goal, chosen.minutes) }); }, [coach]);
  useEffect(() => {
    if (!signedIn || pickPref() !== "on") return;
    let live = true;
    void fetchTodayRides().then(rides => { if (live && rides) { apply(mergeRides(readRideLog(), rides), true); redraw(n => n + 1); } }).catch(() => {});
    return () => { live = false; };
  }, [signedIn]);
  // A strap paired after the pick (saved devices come back after the page): All out may stand now.
  const strapOn = useSensors(s => !!s.sources.hr);
  useEffect(() => { if (todaysPick && pickPref() === "on") { apply(todaysPick.rides, todaysPick.account); redraw(n => n + 1); } }, [strapOn]);
  // The companion's line while its pick stands (the reason in place of the session's own words).
  const reason = todaysPick && todaysPick.id === coach && pickPref() === "on" ? todaysPick.pick.reason : null;
  // The rider's word on their legs (only ever down): offered while the pick is a hard session, and
  // while it stands on their word.
  const flatToday = readFlatDays().includes(dayKey(Date.now())), askFlat = !!reason && (todaysPick!.pick.goal !== "steady" || flatToday);
  const setFlat = (on: boolean) => { setFlatToday(on); if (todaysPick) apply(todaysPick.rides, todaysPick.account); redraw(n => n + 1); };
  // What the session needs, as it is connected (re-read as devices come and go).
  useSensors(s => s.devices); useSensors(s => s.sources);
  // (What it still needs is the start button's own word: NEEDS A SMART TRAINER.)
  const heart = !!useSensors.getState().sources.hr;
  // The rider's own pick: theirs for the rest of the day.
  const pick = (goal: CoachGoal, minutes: CoachMinutes) => { const id = coachId(goal, minutes), day = readPickDay(); if (day) writePickDay({ ...day, chosen: id === todaysPick?.id ? undefined : id }); setPlan({ coach: id }); };
  return <>
    {/* The time and the feel on one line where there is room (the tab fits the page at 1280 × 760). */}
    <div className="op-mode-row op-mode-pair">
      <div className="op-mode-chips" role="radiogroup" aria-label="Time">
        {COACH_MINUTES.map(m => <button key={m} type="button" role="radio" aria-checked={m === chosen.minutes} data-moved={moved?.minutes && m === chosen.minutes ? "" : undefined} onClick={() => pick(chosen.goal, m)}>{m ? `${m} min` : "Until I stop"}</button>)}
      </div>
      <div className="op-mode-chips" role="radiogroup" aria-label="Feel">
        {COACH_GOALS.map(g => <button key={g.id} type="button" role="radio" aria-checked={g.id === chosen.goal} data-moved={moved?.goal && g.id === chosen.goal ? "" : undefined} onClick={() => pick(g.id, chosen.minutes)}>{g.label}</button>)}
      </div>
      {/* The game (wheelGame.ts): the same session, chasing a pace partner; dropped, you lose. */}
      <div className="op-mode-chips"><button type="button" role="switch" aria-checked={!!wheel} onClick={() => setPlan({ wheel: !wheel })}>Hold the wheel</button></div>
    </div>
    <p className="op-mode-note" data-today={reason ? "" : undefined}>{wheel ? `A pace partner rides the session, the coach steering it by you: stay on its wheel. Gapped ${fmtGap(WARN_M, units)}, ${WARN_S} s to close it; dropped, you lose. ` : ""}{reason ?? COACH_GOALS.find(g => g.id === chosen.goal)!.about}{askFlat && <> <button type="button" aria-pressed={flatToday} className="op-mode-flat" onClick={() => setFlat(!flatToday)}>{flatToday ? "Undo." : "Flat legs today?"}</button></>} Steered by {heart ? "your heart rate" : "your legs (or a heart-rate strap)"}.</p>
  </>;
}

function RaceChoice({ route, closed, events }: { route?: { name: string; length: number }; closed: boolean; events: ModeEvents }) {
  const setPlan = useRidePlan(s => s.setPlan), tt = useRidePlan(s => !!s.tt), { options, chosen } = useRaceLength(route?.length, closed), need = useRaceNeed();
  const rides = useScheduledRides("race"), [later, setLater] = useState(false), [note, setNote] = useState("");
  // Signed out (raceAccess.ts): why, in a line; the races coming up still listed. (Signed in without
  // measured power: the lengths, scheduling and the race's own words as ever; the start button says
  // NEEDS A TRAINER OR POWER METER.)
  if (need === "account") return <>
    <p className="op-mode-note">{RACE_NEED_TEXT[need]}</p>
    <ScheduledRides kind="race" list={rides.events} replace={rides.replace} signedIn={rides.signedIn} {...events} />
  </>;
  // (A scheduled ride is a bunch race: a time trial is ridden now.)
  const schedulable = !tt && canSchedule(rides.signedIn, route?.name), scheduling = later && schedulable && chosen !== undefined;
  return <>
    {options.length ? <div className="op-mode-chips" role="radiogroup" aria-label="Race distance">
      {options.map(o => <button key={o.m} type="button" role="radio" aria-checked={o.m === chosen} onClick={() => setPlan({ raceM: o.m })}>{o.chip}</button>)}
      {schedulable && <button type="button" className="setup-text-button op-mode-later" aria-expanded={later} onClick={() => { setNote(""); setLater(!later); }}>Later…</button>}
    </div> : <p className="op-mode-note">This route is too short for a race.</p>}
    {/* A bunch race, or a time trial: no one drafts, each rides alone against the clock. */}
    {options.length > 0 && !scheduling && <div className="op-mode-chips" role="radiogroup" aria-label="Race kind">
      <button type="button" role="radio" aria-checked={!tt} onClick={() => setPlan({ tt: false })}>Bunch race</button>
      <button type="button" role="radio" aria-checked={tt} onClick={() => { setLater(false); setPlan({ tt: true }); }}>Time trial</button>
    </div>}
    {scheduling ? <ScheduleLater kind="race" route={route!.name} distance={chosen} done={(e, n) => { if (e) rides.replace(e); setLater(false); setNote(n ?? ""); }} />
      : options.length > 0 && <p className="op-mode-note">{note || `${tt ? "No one drafts: you ride alone against the clock. " : ""}${route && isCustomRoute(route.name)
        ? "Called as you arrive: the pack races too, and anyone here can join in the 15-second countdown. Measured power is checked."
        : `Its own room: the pack races too, and anyone who picks this ${tt ? "time trial" : "race"} in the next 30 s lines up with you. Measured power is checked.`}`}</p>}
    <ScheduledRides kind="race" list={rides.events} replace={rides.replace} signedIn={rides.signedIn} {...events} />
  </>;
}

function GroupChoice({ route, invite, join, events }: { route?: string; invite: string; join: (f: Friend) => void; events: ModeEvents }) {
  const { together, setPlan } = useRidePlan(), signedIn = useAccount(s => s.status === "signedIn");
  const [copied, setCopied] = useState(false), [riding, setRiding] = useState<Friend[]>([]);
  const rides = useScheduledRides("group"), [later, setLater] = useState(false), [note, setNote] = useState("");
  useEffect(() => {
    if (!signedIn) return;
    let live = true;
    const load = () => friendList().then(list => { if (live) setRiding((list?.friends ?? []).filter(joinable)); }).catch(() => {});
    load();
    const id = setInterval(load, 15000);
    return () => { live = false; clearInterval(id); };
  }, [signedIn]);
  const copy = () => navigator.clipboard?.writeText(invite).then(() => { setCopied(true); useRidePlan.setState({ invitedFor: route ?? null }); setTimeout(() => setCopied(false), 1800); }, () => {});
  // The link copied was for another route: friends who open it would wait there, alone.
  const invitedFor = useRidePlan(s => s.invitedFor), elsewhere = !!invitedFor && !!route && invitedFor !== route;
  // Signed out: why, in a line (the owner's call: group rides are for accounts); the group rides
  // coming up still listed.
  if (!signedIn) return <>
    <p className="op-mode-note">{GROUP_NEEDS_ACCOUNT}</p>
    <ScheduledRides kind="group" list={rides.events} replace={rides.replace} signedIn={rides.signedIn} {...events} />
  </>;
  return <>
    <div className="op-mode-row">
      <button type="button" className="op-mode-button" onClick={copy}>{copied ? "Link copied" : "Copy invite link"}</button>
      <label className="op-mode-check"><input type="checkbox" checked={!!together} onChange={e => setPlan({ together: e.target.checked })} />Keep everyone together</label>
      {canSchedule(signedIn, route) && <button type="button" className="setup-text-button op-mode-later" aria-expanded={later} onClick={() => { setNote(""); setLater(!later); }}>Later…</button>}
    </div>
    {riding.length > 0 && <div className="op-mode-row op-mode-friends" aria-label="Friends riding now">
      {riding.slice(0, 3).map(f => <button key={f.id} type="button" className="op-mode-button" onClick={() => join(f)}>Join {f.name}</button>)}
    </div>}
    {later && canSchedule(signedIn, route) ? <ScheduleLater kind="group" route={route!} together={together} done={(e, n) => { if (e) rides.replace(e); setLater(false); setNote(n ?? ""); }} />
      : <p className="op-mode-note">{note || (elsewhere ? <>The link you copied is for {events.titleOf(invitedFor!)}: copy this route's, or friends who open that one ride there alone.</>
        : <>A private room on this route: friends who open the link start next to you.{together ? " Stronger riders are held back and dropped ones pulled up." : ""}{!signedIn ? " Signed in, your friends riding now show here." : ""}</>)}</p>}
    <ScheduledRides kind="group" list={rides.events} replace={rides.replace} signedIn={rides.signedIn} {...events} />
  </>;
}

/** Your best ride here: the fastest average of your rides of five minutes or more on measured power
 *  (ridesToRace, as the ghost races it). */
function GhostChoice({ route: shown }: { route?: { name: string; length: number } }) {
  const route = shown?.name, length = shown?.length ?? 0, settled = useAccount(a => a.status !== "checking"), me = useAccount(a => a.user?.id);
  const units = useUnits(s => s.units), [best, setBest] = useState<{ at: number; mps: number } | null | undefined>(undefined);
  useEffect(() => {
    if (!route) return;
    let live = true;
    setBest(undefined);
    listSavedRides().catch(() => []).then(rides => {
      if (!live) return;
      const here = ridesToRace(rides, route, length, useAccount.getState().status, me).best[0];
      setBest(here ? { at: here.savedAt, mps: here.stats.distance / here.stats.time } : null);
    });
    return () => { live = false; };
  }, [route, length, settled, me]);
  // No ride to race yet: the route list and the start button say so.
  if (!route) return null;
  return <p className="op-mode-note">{best === undefined ? "Looking for your best ride here…" : best ? `Your best here: ${new Date(best.at).toLocaleDateString(undefined, { day: "numeric", month: "short" })} at ${toSpeed(best.mps, units).toFixed(1)} ${speedUnit(units)}. It rides beside you as a ghost: beat it.` : "No ride of 5 minutes here on a trainer or power meter yet: one sets the ghost to race next time."}</p>;
}
