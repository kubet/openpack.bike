// A ride's page (ui/RideDetail.tsx, kept here; ui/RideAnalysis.tsx, on the account), what both
// share: the four numbers on top, and the metrics its one chart offers over the height profile.
import { climb, climbUnit, distance, distanceUnit, speed, speedUnit, type Units } from "./units";

export type MetricId = "p" | "hr" | "c" | "v";
/** The chart's metrics in the control's order (short: a phone's label). */
export const RIDE_METRICS: readonly { id: MetricId; label: string; short: string; color: string; digits: number; unit: (u: Units) => string }[] = [
  { id: "p", label: "Power", short: "Power", color: "#f0c93a", digits: 0, unit: () => "W" },
  { id: "hr", label: "Heart rate", short: "HR", color: "#ff7a6b", digits: 0, unit: () => "bpm" },
  { id: "c", label: "Cadence", short: "Cad.", color: "#6fd3c4", digits: 0, unit: () => "rpm" },
  { id: "v", label: "Speed", short: "Speed", color: "#9ab7ff", digits: 1, unit: speedUnit },
];

/** The metrics a ride's chart offers: those with a value somewhere in the ride, Power first. */
export function chartMetrics(series: Partial<Record<MetricId, readonly (number | null | undefined)[]>>): MetricId[] {
  return RIDE_METRICS.filter(m => series[m.id]?.some(v => v !== null && v !== undefined && Number.isFinite(v))).map(m => m.id);
}

/** A number as a tile: its name, the value, its unit small. */
export interface Tile { label: string; value: string; unit?: string }

/** The four numbers on top of a ride's page: distance, time, climb, and average power, or with no
 *  measured power (null) the average speed. `more`: the speed when power took its place, the first
 *  of More numbers. */
export function rideHero(r: { distanceM: number; /** The time as the page says it (formatRideTime). */ time: string; climbM: number; avgPowerW: number | null; avgSpeedMs: number | null }, units: Units): { hero: Tile[]; more: Tile[] } {
  const avgSpeed: Tile = { label: "Avg speed", value: r.avgSpeedMs === null ? "—" : speed(r.avgSpeedMs, units).toFixed(1), unit: speedUnit(units) };
  const hero: Tile[] = [
    { label: "Distance", value: distance(r.distanceM, units).toFixed(1), unit: distanceUnit(units) },
    { label: "Time", value: r.time },
    { label: "Climb", value: String(Math.round(climb(r.climbM, units))), unit: climbUnit(units) },
    r.avgPowerW === null ? avgSpeed : { label: "Avg power", value: String(Math.round(r.avgPowerW)), unit: "W" },
  ];
  return { hero, more: r.avgPowerW === null ? [] : [avgSpeed] };
}

/** The best power the Rides card shows, and Your fitness under its power profile: a minute to an hour. */
export const CARD_BESTS: [number, string][] = [[60, "1 min"], [300, "5 min"], [1200, "20 min"], [3600, "1 h"]];
