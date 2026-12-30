-- A ride pedalled on a trainer or power meter (90 % of its pedalled seconds, measured or estimated
-- from wheel speed) or outdoors: only such rides count toward the badges (keyboard riding is play,
-- 2026-10-04); totals keep their sums apart, lifelong as the totals are.
ALTER TABLE rides ADD COLUMN measured INTEGER NOT NULL DEFAULT 0;
ALTER TABLE totals ADD COLUMN badge_rides INTEGER NOT NULL DEFAULT 0;
ALTER TABLE totals ADD COLUMN badge_moving_s INTEGER NOT NULL DEFAULT 0;
ALTER TABLE totals ADD COLUMN badge_distance_m REAL NOT NULL DEFAULT 0;
ALTER TABLE totals ADD COLUMN badge_climb_m REAL NOT NULL DEFAULT 0;

-- The rides kept so far, by their analysis (most of their power from a meter or a trainer).
UPDATE rides SET measured = 1 WHERE route_key = 'outdoor'
  OR id IN (SELECT ride_id FROM ride_analyses WHERE json_extract(analysis, '$.summary.power.source') IN ('measured', 'estimated'));
UPDATE totals SET
  badge_rides = (SELECT COUNT(*) FROM rides r WHERE r.user_id = totals.user_id AND r.measured = 1),
  badge_moving_s = (SELECT COALESCE(SUM(moving_s), 0) FROM rides r WHERE r.user_id = totals.user_id AND r.measured = 1),
  badge_distance_m = (SELECT COALESCE(SUM(distance_m), 0) FROM rides r WHERE r.user_id = totals.user_id AND r.measured = 1),
  badge_climb_m = (SELECT COALESCE(SUM(climb_m), 0) FROM rides r WHERE r.user_id = totals.user_id AND r.measured = 1);
