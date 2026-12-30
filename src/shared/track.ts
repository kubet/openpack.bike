// Authoritative track definition shared by server and client.
// A closed-loop spline parameterised by arc-length `s` (metres).
// Both sides must agree on length & shape so collisions/positions sync.

export interface TrackPoint {
  x: number;
  z: number;
  // Absolute elevation at this control point (m). The closed loop must end where
  // it started so we don't get a vertical jump — keep the integral close to 0.
  y: number;
  // grade hint at this control point [-0.1 .. 0.1] (rise per metre).
  // Server uses for physics; client samples for visual elevation feel.
  grade?: number;
}

// Track lane half-width (m) — used as the centerline-to-shoulder distance.
// Bumped from 4 → 6 so the road reads as a real two-lane road (~9 m of
// tarmac across at ROAD_HALF = TRACK_HALF_WIDTH × 0.75) instead of a
// bike-lane.
export const TRACK_HALF_WIDTH = 6;

// Asphalt halfwidth. The 0.75 factor leaves the outer quarter as shoulder
// while keeping a ~9 m road. Canonical home — every consumer imports from
// here so the road, road-bed carve, and edge props can't drift apart.
export const ROAD_HALF = TRACK_HALF_WIDTH * 0.75;
