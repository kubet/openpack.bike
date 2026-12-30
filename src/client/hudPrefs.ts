// The rider's HUD: how big, which power, and which panels. Kept in this browser and, signed in,
// in the account (op:hud is a synced setting).
import { create } from "zustand";

export type PowerShown = "instant" | "3s";
/** The rows a rider can pick under speed and power, in the order they chose. */
export const HUD_FIELDS = ["cadence", "hr", "wkg", "avgPower", "np", "energy", "kcal", "lap"] as const;
export type HudField = typeof HUD_FIELDS[number];
export const HUD_FIELD_PRESETS: { id: string; label: string; fields: HudField[] }[] = [
  { id: "default", label: "Default", fields: ["cadence", "hr", "lap"] },
  { id: "training", label: "Training", fields: ["np", "avgPower", "hr", "cadence"] },
  { id: "racing", label: "Racing", fields: ["wkg", "hr", "cadence", "lap"] },
];
/** `voice`: spoken cues and beeps (workout steps, climbs, races); off unless chosen. `coach`: the live
 *  coach's words (paid), on unless turned off; `coachRide`: the free ride it coaches (auto: steady,
 *  easy on a deeply tired day; liveCoach.ts states). `status`: the
 *  ride's numbers spoken every so many seconds (0: only when asked, with Say my numbers). `mini`: the
 *  mini view opens with each ride (where the browser has one). */
export interface HudPrefs { scale: number; power: PowerShown; map: boolean; profile: boolean; riders: boolean; voice: boolean; coach: boolean; coachRide: CoachRide; status: number; fields: HudField[]; mini: boolean }
export const COACH_RIDES = ["auto", "easy", "steady", "hard"] as const;
export type CoachRide = typeof COACH_RIDES[number];
export const STATUS_EVERY = [0, 60, 120, 300] as const;
export const HUD_SCALES = [{ value: .85, label: "Small" }, { value: 1, label: "Medium" }, { value: 1.2, label: "Large" }, { value: 1.4, label: "Extra large" }] as const;
export const HUD_KEY = "op:hud";
const DEFAULTS: HudPrefs = { scale: 1, power: "instant", map: true, profile: true, riders: true, voice: false, coach: true, coachRide: "auto", status: 0, fields: HUD_FIELD_PRESETS[0].fields, mini: true };

/** A stored value made safe: unknown sizes fall back to Medium, anything missing to the default. */
export function normalizeHud(value: unknown): HudPrefs {
  const v = (value && typeof value === "object" ? value : {}) as Partial<Record<keyof HudPrefs, unknown>>;
  const bool = (x: unknown, d: boolean) => typeof x === "boolean" ? x : d;
  return {
    scale: HUD_SCALES.some(s => s.value === v.scale) ? v.scale as number : DEFAULTS.scale,
    power: v.power === "3s" ? "3s" : "instant",
    map: bool(v.map, DEFAULTS.map), profile: bool(v.profile, DEFAULTS.profile), riders: bool(v.riders, DEFAULTS.riders), voice: bool(v.voice, DEFAULTS.voice), coach: bool(v.coach, DEFAULTS.coach),
    coachRide: COACH_RIDES.includes(v.coachRide as CoachRide) ? v.coachRide as CoachRide : DEFAULTS.coachRide,
    status: STATUS_EVERY.includes(v.status as never) ? v.status as number : DEFAULTS.status,
    fields: Array.isArray(v.fields) ? [...new Set(v.fields.filter((f): f is HudField => HUD_FIELDS.includes(f as HudField)))].slice(0, HUD_FIELDS.length) : DEFAULTS.fields,
    mini: bool(v.mini, DEFAULTS.mini),
  };
}
function load(): HudPrefs { try { return normalizeHud(JSON.parse(localStorage.getItem(HUD_KEY) ?? "{}")); } catch { return DEFAULTS; } }

export const useHud = create<HudPrefs & { setHud(p: Partial<HudPrefs>): void }>(set => ({
  ...load(),
  setHud: p => set(s => {
    const next = normalizeHud({ ...s, ...p });
    try { localStorage.setItem(HUD_KEY, JSON.stringify(next)); } catch { /* kept for this visit */ }
    return next;
  }),
}));

/** Normalized power: the 30 s rolling mean, sampled each second, as a fourth-power mean (Coggan).
 *  `add` takes a power sample every `dt` s; `value` is null for the first 30 s. */
export function normalizedPower(dt = .1) {
  const size = Math.round(30 / dt), window = new Float64Array(size);
  let at = 0, filled = 0, sum = 0, sinceSecond = 0, sum4 = 0, seconds = 0;
  return {
    add(watts: number) {
      sum += watts - window[at]; window[at] = watts; at = (at + 1) % size; filled = Math.min(size, filled + 1);
      if ((sinceSecond += dt) >= 1 - 1e-9) { sinceSecond = 0; if (filled === size) { const mean = Math.max(0, sum / size); sum4 += mean ** 4; seconds++; } }
    },
    value(): number | null { return seconds ? (sum4 / seconds) ** .25 : null; },
  };
}

/** The mean of the last 3 s of power (what "3 s power" shows): samples in, the window's mean out. */
/** rollingMean over one input's watts: a switch of input starts it afresh (the keyboard's game
 *  watts are no part of a trainer's 3 s power, nor of the zone it shows). */
export function inputMean(window: { input?: string; samples: [number, number][] }, input: string, now: number, value: number): number {
  if (window.input !== input) { window.samples.length = 0; window.input = input; }
  return rollingMean(window.samples, now, value);
}
export function rollingMean(window: [number, number][], now: number, value: number, spanMs = 3000): number {
  window.push([now, value]);
  while (window.length > 1 && now - window[0][0] > spanMs) window.shift();
  return window.reduce((sum, [, w]) => sum + w, 0) / window.length;
}
