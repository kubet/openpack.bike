// The ride ghost as the ride keeps it (rideGhost.ts has the path): which ride it is (your last or
// best saved here, or a recorded one), and where it is each step of the ride's clock. The ride
// engine steps it, so the ghost races you with or without the 3D (the simple mode, a hidden tab);
// the scene only draws it where it is (`RideGhost`).
import { useEffect, useRef } from "react";
import type { TrackPath } from "./track";
import { getMap } from "./mapClient";
import { liveRef, useGame } from "./store";
import { routeStation } from "@shared/routeCurve";
import { currentRecording } from "./rideRecorder";
import { fmtSpeed, useUnits } from "./units";
import { listSavedRides, ridesToRace } from "./world/savedRides";
import { useAccount } from "./account";
import { geoToRoute, ghostDistance, ghostGap, ghostPath, ghostRouteKey, loadGhostFile, pickGhost, placeRide, rideClock, routePoints, type GhostPath } from "./rideGhost";


/** Loads the chosen ghost for the route and returns its step: liveRef.ghostS / ghostV and the race
 *  with it (ghostAheadM / ghostGapS), or null. */
export function useRideGhost(track: TrackPath): () => void {
  const path = useRef<GhostPath | null>(null);
  // Whose rides: read again once the account is known, not as a connection comes and goes mid-ride.
  const choice = useGame(state => state.ghostChoice), fileCount = useGame(state => state.ghostFile), settled = useAccount(a => a.status !== "checking"), me = useAccount(a => a.user?.id);
  useEffect(() => {
    let live = true;
    const map = getMap(), key = ghostRouteKey(map.meta), day = (t: number) => new Date(t).toLocaleDateString(undefined, { day: "numeric", month: "short" });
    // The ride in the route's file, or a file chosen here: placed on the route by its GPS.
    const file = loadGhostFile(key), recordedRide = file?.ride ?? map.meta.imported?.ride, geo = map.meta.geoReference;
    const recorded = recordedRide && geo ? placeRide(recordedRide, (lat, lon) => geoToRoute(lat, lon, geo), routePoints(track), track.length / track.samples, track.closed) : null;
    const recordedName = file?.name ?? (map.meta.imported?.recordedAt ? day(Date.parse(map.meta.imported.recordedAt)) : "from the route's file");
    // The most recent ride saved here (not the one under way, when it is carried on).
    void listSavedRides().catch(() => []).then(rides => {
      if (!live) return;
      const { here, best: fastest } = ridesToRace(rides, key, track.length, useAccount.getState().status, me, currentRecording()?.id);
      let last: { path: GhostPath; savedAt: number } | null = null;
      for (const ride of here) {
        const ghost = ghostPath(ride.samples, ride.events, track.length, track.closed, ride.routeLength);
        if (ghost) { last = { path: ghost, savedAt: ride.savedAt }; break; }
      }
      // Your best ride here: the fastest average of your rides of five minutes or more on measured power.
      let best: { path: GhostPath; savedAt: number; mps: number } | null = null;
      for (const ride of fastest) {
        const ghost = ghostPath(ride.samples, ride.events, track.length, track.closed, ride.routeLength);
        if (ghost) { best = { path: ghost, savedAt: ride.savedAt, mps: ride.stats.distance / ride.stats.time }; break; }
      }
      useGame.setState({ ghostSources: { ...(last ? { last: day(last.savedAt) } : {}), ...(best ? { best: `${day(best.savedAt)} · ${fmtSpeed(best.mps, useUnits.getState().units)}` } : {}), ...(recorded ? { recorded: recordedName } : {}) } });
      const pick = pickGhost(choice, { last: !!last, best: !!best, recorded: !!recorded });
      path.current = pick === "best" ? best?.path ?? null : pick === "last" ? last?.path ?? null : pick === "recorded" ? recorded : null;
      liveRef.ghostLabel = pick === "best" ? "Best ride" : pick === "last" ? "Last ride" : "Recorded ride";
    });
    return () => { live = false; path.current = null; liveRef.ghostS = null; liveRef.ghostAheadM = liveRef.ghostGapS = null; };
  }, [track, choice, fileCount, settled, me]);
  // The ghost at this second of the ride clock: where it is, and its speed over the second round it.
  return () => {
    const ghost = path.current, recording = currentRecording();
    const seconds = recording ? rideClock(recording.events, Date.now()) : 0, d = ghost && seconds > 0 ? ghostDistance(ghost, seconds) : null;
    if (!ghost || d === null) { liveRef.ghostS = liveRef.ghostAheadM = liveRef.ghostGapS = null; return; }
    const ahead = ghostDistance(ghost, seconds + .5), behind = ghostDistance(ghost, Math.max(0, seconds - .5));
    liveRef.ghostS = routeStation(ghost.start + d, track.length, track.closed);
    liveRef.ghostV = ahead !== null && behind !== null ? Math.max(0, ahead - behind) : 0;
    // The race, at your last recorded second (its clock and distance together), from where you set
    // off on the road, as the ghost is placed (its start and its distance).
    const last = recording?.samples.at(-1), gap = last ? ghostGap(ghost, rideClock(recording!.events, last.t), recording!.samples[0].s ?? 0, last.d, track.length, track.closed) : null;
    liveRef.ghostAheadM = gap?.m ?? null;
    liveRef.ghostGapS = gap?.s ?? null;
  };
}
