-- Each rider's weeks ridden (their own weeks, as the streak counts them): the streak is read from
-- the set, so a ride added late (an outdoor file the day after, a ride finished on the next start)
-- mends it where counting forward reset it. `measured`: a measured ride among them, kept for the
-- owner's call on whether keyboard weeks earn the streak badges (a ride's verdict can't be read back
-- once it has expired).
CREATE TABLE ride_weeks (
  user_id  TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  week     INTEGER NOT NULL,
  measured INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (user_id, week)
);
-- The weeks of the rides still kept (in the rider's last offset)...
INSERT OR IGNORE INTO ride_weeks (user_id, week, measured)
  SELECT r.user_id, (r.started_at / 1000 + COALESCE(t.tz_offset_min, 0) * 60 + 259200) / 604800, MAX(r.measured)
  FROM rides r LEFT JOIN totals t ON t.user_id = r.user_id GROUP BY r.user_id, 2;
-- ...and those the streak has counted (its run up to its last week).
WITH RECURSIVE run(user_id, week, n) AS (
  SELECT user_id, last_week, streak_weeks FROM totals WHERE streak_weeks > 0
  UNION ALL SELECT user_id, week - 1, n - 1 FROM run WHERE n > 1
)
INSERT OR IGNORE INTO ride_weeks (user_id, week, measured)
  SELECT run.user_id, run.week, CASE WHEN t.badge_rides > 0 THEN 1 ELSE 0 END FROM run JOIN totals t ON t.user_id = run.user_id;
