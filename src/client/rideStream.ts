// A ride for the account's analysis (backend/internal/analysis, stream v1): its seconds as columns
// (time, distance, station, height, speed, power measured and as the physics used it, cadence, heart
// rate, grade, wind, surface, draft, trainer target, power source) and what the physics rode with
// (weight, bike, CdA, drivetrain, air), gzip-compressed. Rides recorded before these columns existed
// have none: their analysis would be a guess, so they get none.
import type { SavedRide } from "./rideRecorder";
import type { RideSample } from "./world/fitExport";
import { AIR_DENSITY, DRIVETRAIN_EFFICIENCY } from "@shared/ridePhysics";
import { BIKE, riderCdA } from "@shared/bikes";

export const STREAM_VERSION = 1;

export interface RideContext { weightKg: number; ftp: number | null; age: number | null; hrMax?: number | null }

const col = (samples: RideSample[], pick: (s: RideSample) => number | undefined, digits: number) =>
  samples.map(s => { const v = pick(s); return v === undefined || !Number.isFinite(v) ? null : Math.round(v * 10 ** digits) / 10 ** digits; });

/** The stream's JSON, or null when the ride lacks what the analysis needs. */
export function rideStream(ride: SavedRide, rider: RideContext) {
  const samples = ride.samples;
  if (samples.length < 2 || samples.some(s => s.sp === undefined || s.g === undefined || s.src === undefined)) return null;
  const weightKg = ride.weightKg ?? rider.weightKg, t0 = samples[0].t;
  return {
    version: STREAM_VERSION,
    meta: {
      weightKg, bikeKg: BIKE.bikeKg, cdA: Math.round(riderCdA(weightKg) * 1e4) / 1e4, eta: DRIVETRAIN_EFFICIENCY, rho: AIR_DENSITY,
      // Heart-rate zones only from a max the rider set: one guessed from age (208 − 0.7 × age) is often
      // 10 bpm off, which moves a whole zone.
      ftp: rider.ftp, hrMax: rider.hrMax ?? null,
      map: ride.map, routeLength: ride.routeLength, closed: ride.closed, estimated: !!ride.estimated,
      // The session ridden, for the companion's pick on the rider's other devices (todayPick.ts).
      ...(ride.workout?.id ?? ride.session ? { session: ride.workout?.id ?? ride.session } : {}),
    },
    t: samples.map(s => s.t - t0),
    d: col(samples, s => s.d, 1), s: col(samples, s => s.s ?? 0, 1), alt: col(samples, s => s.alt, 1), v: col(samples, s => s.v, 2),
    p: col(samples, s => s.p, 1), sp: col(samples, s => s.sp, 1), c: col(samples, s => s.c, 0), hr: col(samples, s => s.hr, 0),
    g: col(samples, s => s.g, 4), w: col(samples, s => s.w ?? 0, 2), cr: col(samples, s => s.cr ?? .004, 4), dr: col(samples, s => s.dr ?? 0, 1),
    tg: col(samples, s => s.tg, 0), src: samples.map(s => s.src ?? "k").join(""),
    ev: ride.events.map(e => [e.t - t0, e.kind]),
  };
}

/** The stream for the upload, gzip-compressed, or null (see rideStream). A browser without
 *  CompressionStream sends the JSON as it is: the account needs the seconds to know the ride was
 *  pedalled on a trainer (its badges, its apps), not only for the analysis. */
export async function gzipStream(ride: SavedRide, rider: RideContext): Promise<Blob | null> {
  const stream = rideStream(ride, rider);
  if (!stream) return null;
  if (typeof CompressionStream === "undefined") return new Blob([JSON.stringify(stream)], { type: "application/json" });
  const body = new Blob([JSON.stringify(stream)]).stream().pipeThrough(new CompressionStream("gzip"));
  return new Blob([await new Response(body).arrayBuffer()], { type: "application/gzip" });
}
