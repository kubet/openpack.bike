// A signed-in rider's ride analysis and fitness, as the account makes them (backend/internal/analysis,
// GET /me/rides/{id}/analysis and /me/fitness). Guests have their rides' own pages (RideDetail).
import { api } from "./account";
import type { Intensity } from "@shared/plainWorkout";

type Num = number | null;
export interface Zone { zone: number; low: number; high?: number; seconds: number }
export interface MaxPoint { s: number; w: number; at: number }
export interface Climb { startD: number; endD: number; lengthM: number; gainM: number; avgGrade: number; category: string; timeS: number; vam: number; avgPower: number; wkg: number; ferrariWkg: number }
export interface RideAnalysisDoc {
  version: number;
  analyzedAt?: number;
  summary: {
    elapsedS: number; movingS: number; distanceM: number; climbM: number; avgSpeed: number; maxSpeed: number;
    power: { source: "measured" | "mixed" | "estimated" | "keyboard" | "none"; avg: number; np?: number; max: number; kj: number; wkg: number; if?: number; tss?: number; vi?: number; ftp?: number; ftpSource: "set" | "none" };
    hr?: { avg: number; max: number; ef?: number; decoupling?: { pct: number; applies: boolean; why?: string } };
    cadence?: { avg: number; max: number };
  };
  zones: { power?: Zone[]; hr?: Zone[] };
  curve?: MaxPoint[];
  efforts?: { label: string; s: number; w: number; wkg: number; startS: number; startD: number }[];
  wbal?: { cp: number; wPrime: number; recovery?: number; source: "model" | "ftp"; min: number; minAt: number; end: number; breach: boolean; series: [number, number][] };
  energy: { pedal: number; drivetrain: number; aero: number; draftSaved: number; rolling: number; gravityUp: number; gravityDown: number; kinetic: number; residual: number; residualPct: number; draftTimePct: number; draftShareOfAeroPct: number };
  climbs: Climb[];
  series: { d: Num[]; alt: Num[]; p: Num[]; hr: Num[]; v: Num[]; wbal: Num[]; draft: Num[] };
  quality: { samples: number; gapSeconds: number; powerDropoutSeconds: number; spikesFixed: number; hrDropoutSeconds: number; cleanedFrom?: string[] };
}
export interface CurvePoint { s: number; w: number; ride: string; at: string; start: number }
/** eftp: the model's FTP (95 % of its 20-minute power), 0 until it holds an all-out effort of 12
 *  minutes or more; eftpHalf its 95 % interval's half-width. */
export interface PowerModel { cp: number; wPrime: number; pmax: number; /** Independent efforts among the points. */ efforts?: number; /** false: no sprint fitted, pmax is τ's prior. */ pmaxFitted?: boolean; eftp: number; eftpHalf?: number; cpSee: number; wPrimeSee: number; /** 95 % intervals' half-widths (Student's t), as eftpHalf. */ cpHalf?: number; wPrimeHalf?: number; cpSeePct: number; wPrimeSeePct: number; ok: boolean; points: CurvePoint[]; need?: string }
export interface PMCDay { day: string; tss: number; ctl: number; atl: number; tsb: number; ramp: number }
/** The model six weeks ago against today's: `beyond` when a change is past both fits' error. */
export interface ModelChange { since: number; cp: { from: number; to: number; beyond: boolean }; wPrime: { from: number; to: number; beyond: boolean } }
/** How fast the rider's W′ comes back below CP against Skiba's model (1), from their hardest
 *  interval rides (backend/internal/analysis/recovery.go): 1 until two rides show more. */
export interface Recovery { r: number; rides: number; bounds: number[] }
/** The rider's best 5 and 20 minutes after `after` kJ/kg of work in a ride (0: from the start),
 *  in 90 days, and how many rides reached each threshold (backend/internal/analysis/durability.go). */
export interface Durability { best: { after: number; s: number; w: number; ride: string; at: number }[]; reached: Record<string, number> }
/** `powerRides`: rides with power (a curve; keyboard rides have none); `noLoad`: rides with power in
 *  the load's six weeks that carry none (no FTP was set for them). */
/** How the rider rides (backend analysis/riding.go): the last six weeks' rides and moving time (s),
 *  their time easy / steady / hard (s) by power or heart-rate zones, cadence, power per heartbeat
 *  (W/bpm, rides of 20 min+) and the six weeks before's, the highest heart rate any ride reached. */
export interface Riding { rides: number; movingS: number; mix?: { easy: number; steady: number; hard: number; from: "power" | "hr" | "both" }; cadence?: number; ef?: number; efRides?: number; efBefore?: number; hrSeen?: number }
export interface Fitness { rides: number; powerRides?: number; /** Rides with power of any kind, those the plan let go too. */ powerLoads?: number; noLoad?: number; curve90: CurvePoint[]; curveAll: CurvePoint[]; model: PowerModel; recovery?: Recovery; durability?: Durability; pmc: PMCDay[]; change?: ModelChange; riding?: Riding; /** The six weeks' rides with no FTP set whose load came from the power model's FTP or the heart. */ loadFrom?: { model?: number; hr?: number } }

/** The ride's analysis, or why there is none. */
export async function fetchRideAnalysis(rideId: string): Promise<{ ok: true; analysis: RideAnalysisDoc } | { ok: false; message: string }> {
  const res = await api<RideAnalysisDoc>("GET", `/me/rides/${encodeURIComponent(rideId)}/analysis`);
  return res.ok ? { ok: true, analysis: res.data } : { ok: false, message: res.message };
}

/** The rider's fitness, their days in their own time zone. */
/** Ask your rides (api/ask.go): how the question was read, and the rides' answer (null: none, and
 *  `empty` says what's missing), or `unread` when it couldn't be read. */
export interface AskQuery { kind: "best_power" | "total" | "record" | "fitness" | "riding"; metric?: string; duration?: number; window?: string }
export interface AskReply {
  query?: AskQuery;
  answer?: { value: number; unit: string; s?: number; at?: number; ride?: string; rides?: number; se?: number; mix?: { easy: number; steady: number; hard: number; from: string }; before?: number } | null;
  empty?: string;
  unread?: "other" | "metric";
}
export async function askRides(q: string): Promise<AskReply | { error: string }> {
  const res = await api<AskReply>("POST", "/me/ask", { q, tz: -new Date().getTimezoneOffset(), zone: timeZone() });
  return res.ok ? res.data : { error: res.message };
}

/** A paid rider's intensity phrases the plain-words table doesn't know, read by Jev into its zones
 *  (backend api/words.go): by phrase, the ones read with confidence; null when it can't be asked. */
export async function readWorkoutWords(phrases: string[]): Promise<Record<string, Intensity> | null> {
  // (The server reads the first 5 phrases of up to 40 letters and numbers: those are sent.)
  phrases = phrases.filter(p => /^[a-z0-9 ]{1,40}$/.test(p)).slice(0, 5);
  if (!phrases.length) return {};
  const res = await api<{ zones: Record<string, Intensity> }>("POST", "/me/workout/words", { phrases });
  return res.ok ? res.data.zones : null;
}

/** A signed-in rider's analysed rides of the last four weeks, as the pick reads them (GET /me/today). */
export interface TodayRide { id?: string; at: number; time: number; np?: number; ftp?: number; measured: number; session?: string }
export async function fetchTodayRides(): Promise<TodayRide[] | null> {
  const res = await api<{ rides: TodayRide[] }>("GET", "/me/today");
  return res.ok && Array.isArray(res.data.rides) ? res.data.rides : null;
}

/** The rider's fitness; `except`, a ride's client id: without that ride (a summary's bests leave out
 *  the ride they sum up). Asked once a minute at most for the same question (a race asks from its
 *  pace plan and its panel, a session from its coach). */
const fitnessAsked = new Map<string, { at: number; answer: Promise<Fitness | null> }>();
export function fetchFitness(except?: string): Promise<Fitness | null> {
  const path = `/me/fitness?tz=${-new Date().getTimezoneOffset()}&zone=${encodeURIComponent(timeZone())}${except ? `&except=${encodeURIComponent(except)}` : ""}`, was = fitnessAsked.get(path);
  if (was && Date.now() - was.at < 60_000) return was.answer;
  const answer = api<Fitness>("GET", path).then(res => res.ok ? res.data : null);
  fitnessAsked.set(path, { at: Date.now(), answer });
  answer.then(f => { if (!f) fitnessAsked.delete(path); }, () => fitnessAsked.delete(path));
  return answer;
}

/** The rider's time zone by name (Europe/Belgrade): the server makes each day and a month's edges in
 *  it, summer or winter time as each was (the offset alone is only today's). */
function timeZone(): string {
  try { return Intl.DateTimeFormat().resolvedOptions().timeZone ?? ""; } catch { return ""; }
}
