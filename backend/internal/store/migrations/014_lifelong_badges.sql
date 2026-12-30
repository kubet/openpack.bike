-- 013 summed the badges from the rides still kept, which left out every ride already gone (a plan
-- keeps 60 days or so many rides): lifelong badges were taken back. The badges' sums are the
-- lifelong totals less the kept rides known to be keyboard riding; a kept ride never analysed (saved
-- without its seconds) counts, as it always did.
UPDATE rides SET measured = 1 WHERE measured = 0 AND id NOT IN (SELECT ride_id FROM ride_analyses);
UPDATE totals SET
  badge_rides = MAX(0, rides - (SELECT COUNT(*) FROM rides r WHERE r.user_id = totals.user_id AND r.measured = 0)),
  badge_moving_s = MAX(0, moving_s - (SELECT COALESCE(SUM(moving_s), 0) FROM rides r WHERE r.user_id = totals.user_id AND r.measured = 0)),
  badge_distance_m = MAX(0, distance_m - (SELECT COALESCE(SUM(distance_m), 0) FROM rides r WHERE r.user_id = totals.user_id AND r.measured = 0)),
  badge_climb_m = MAX(0, climb_m - (SELECT COALESCE(SUM(climb_m), 0) FROM rides r WHERE r.user_id = totals.user_id AND r.measured = 0));

-- What the totals hold of each ride, by the client's id, kept when the ride itself goes (deleted,
-- expired, let go past the plan's count): the same ride saved again moves the totals only by its
-- difference, where it used to count again (an old outdoor file uploaded twice, two rides).
CREATE TABLE ride_ledger (
  user_id    TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  client_id  TEXT NOT NULL,
  moving_s   INTEGER NOT NULL,
  distance_m REAL NOT NULL,
  climb_m    REAL NOT NULL,
  energy_kj  REAL NOT NULL,
  measured   INTEGER NOT NULL,
  PRIMARY KEY (user_id, client_id)
);
INSERT INTO ride_ledger (user_id, client_id, moving_s, distance_m, climb_m, energy_kj, measured)
  SELECT user_id, client_id, moving_s, distance_m, climb_m, energy_kj, measured FROM rides;
