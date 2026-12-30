// "Ride for 45 minutes": the route list for the time you have. Each route's time comes from its
// grades and wind (the shapes the server sends when a time or terrain is picked) at an endurance
// effort, 65% of your FTP, with your weight; on the keyboard at the keyboard's power and weight,
// riding alone: loops fill the time with laps.
import { useEffect, useMemo, useState } from "react";
import { riderCdA, systemMass } from "@shared/bikes";
import { estimateRider, ridePlan, routeSeconds, terrainOf, type RouteShape, type Terrain } from "@shared/routeTime";
import { useSensors } from "../ble/state";
import { useGame } from "../store";

// Up to the long days: a metric century takes 3-4 hours, the Tour of the Peaks 5 and more.
export const RIDE_FOR_MINUTES = [20, 30, 45, 60, 90, 120, 180, 240, 300];
export type TerrainPick = "any" | Terrain;
/** How a route fills the time: `climb` is the ride's (every lap of it), `lapClimb` one lap's. */
export interface RouteFit { laps: number; minutes: number; lapMinutes: number; terrain: Terrain; climb: number; lapClimb: number; off: number; closed: boolean }

const saved = <T,>(key: string, ok: (v: string) => boolean, fallback: T): T => { try { const v = localStorage.getItem(key); return v !== null && ok(v) ? v as T : fallback; } catch { return fallback; } };
const store = (key: string, value: string) => { try { localStorage.setItem(key, value); } catch { /* kept for this visit */ } };
const shapes = new Map<string, RouteShape | null>();

export function useRouteFinder<M extends { name: string }>(maps: M[]) {
  const [minutes, setMinutesState] = useState(() => Number(saved("op:rideFor", v => RIDE_FOR_MINUTES.includes(Number(v)), "0")));
  const [terrain, setTerrainState] = useState<TerrainPick>(() => saved("op:terrainPick", v => ["flat", "rolling", "hilly"].includes(v), "any"));
  const [, setVersion] = useState(0);
  const ftp = useGame(s => s.myFtp), ftpSet = useGame(s => s.myFtpSet), weight = useGame(s => s.myWeightKg);
  const keyboard = useSensors(onKeyboard), restoring = useSensors(s => s.restoring);
  const on = minutes > 0 || terrain !== "any";
  const names = maps.map(m => m.name).join(",");

  // Shapes arrive once per route, only while the finder is in use. A route the server no longer has
  // is none; one a busy server left out is asked for again (a null kept it without an estimate
  // until the page was loaded again).
  useEffect(() => {
    if (!on) return;
    const missing = maps.map(m => m.name).filter(n => !shapes.has(n));
    if (!missing.length) return;
    let alive = true;
    fetch(`/api/routes/shapes?names=${missing.map(encodeURIComponent).join(",")}`)
      .then(r => r.ok ? r.json() : {})
      .then((j: { shapes?: Record<string, RouteShape>; gone?: string[] }) => {
        for (const n of missing) if (j.shapes?.[n]) shapes.set(n, j.shapes[n]); else if (j.gone?.includes(n)) shapes.set(n, null);
        if (alive) setVersion(v => v + 1);
      })
      .catch(() => {});
    return () => { alive = false; };
  }, [on, names]);

  // No times while saved devices come back (a trainer rider's would be the keyboard's meanwhile).
  const fits = new Map<string, RouteFit>();
  for (const m of maps) {
    const shape = shapes.get(m.name);
    if (shape && !restoring) fits.set(m.name, routeFit(shape, minutes, keyboard, ftp, weight));
  }
  const key = [...fits.values()].map(f => f.minutes.toFixed(1) + f.terrain).join();
  // Routes of the chosen terrain (unknown ones stay until their shape arrives), closest to the time first.
  const shown = useMemo(() => {
    let list = terrain === "any" ? maps : maps.filter(m => { const f = fits.get(m.name); return !f || f.terrain === terrain; });
    if (minutes) list = [...list].sort((a, b) => (fits.get(a.name)?.off ?? 9) - (fits.get(b.name)?.off ?? 9));
    return list;
  }, [maps, terrain, minutes, key]);

  return {
    minutes, terrain, fits, shown, keyboard, basis: restoring ? null : basisLabel(keyboard, ftp, ftpSet),
    setMinutes: (m: number) => { setMinutesState(m); store("op:rideFor", String(m)); },
    setTerrain: (t: TerrainPick) => { setTerrainState(t); store("op:terrainPick", t); },
  };
}

/** What moves the rider (rideEffort.ts): the keyboard, unless they ride on their trainer or power
 *  meter. A basic trainer's estimated power counts as a trainer for timing: the room moves its watts
 *  at the rider's weight. */
export const onKeyboard = (s: { mode: "keyboard" | "trainer" }) => s.mode !== "trainer";

/** How a route fills the time (`minutes`, 0: any) for this rider: on the keyboard at the keyboard
 *  rider the room moves, riding alone; on a trainer or power meter at 65% of their FTP, at their weight. */
export function routeFit(shape: RouteShape, minutes: number, keyboard: boolean, ftp: number, weightKg: number): RouteFit {
  const rider = estimateRider(keyboard, ftp, weightKg);
  const lap = routeSeconds(shape, rider.watts, systemMass(rider.weightKg), riderCdA(rider.weightKg)), plan = ridePlan(shape, lap, (minutes || 60) * 60);
  return { laps: plan.laps, minutes: plan.seconds / 60, lapMinutes: lap / 60, terrain: terrainOf(shape), climb: plan.laps * shape.climb, lapClimb: shape.climb, off: plan.off, closed: shape.closed };
}

/** What the times are for, under the finder. */
export function basisLabel(keyboard: boolean, ftp: number, ftpSet: boolean): string {
  const { watts } = estimateRider(keyboard, ftp, 0); // (the weight doesn't change the watts)
  return keyboard ? `Times on the keyboard, riding alone: ${watts} W.` : `Times at an endurance effort: ${watts} W, 65% of ${ftpSet ? `your ${ftp} W` : `the ${ftp} W default`} FTP.`;
}

/** "52 min", "1 h 05", "2 h 12". */
export function minutesLabel(minutes: number): string {
  const m = Math.round(minutes);
  return m < 60 ? `${m} min` : `${Math.floor(m / 60)} h ${String(m % 60).padStart(2, "0")}`;
}

/** "3 laps · 46 min" / "1 lap · 2 h 12" / "52 min". */
export function fitLabel(f: RouteFit): string {
  const time = minutesLabel(f.minutes);
  return f.closed ? `${f.laps} lap${f.laps === 1 ? "" : "s"} · ${time}` : time;
}
