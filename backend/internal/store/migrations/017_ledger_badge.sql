-- What each ride adds to the badges' sums, as last judged by its seconds: a save that comes without
-- them keeps the ride's verdict for no more than that (a client that left its seconds out grew a
-- measured 5 km to 500 km of badges).
ALTER TABLE ride_ledger ADD COLUMN badge_moving_s INTEGER NOT NULL DEFAULT 0;
ALTER TABLE ride_ledger ADD COLUMN badge_distance_m REAL NOT NULL DEFAULT 0;
ALTER TABLE ride_ledger ADD COLUMN badge_climb_m REAL NOT NULL DEFAULT 0;
UPDATE ride_ledger SET badge_moving_s = moving_s, badge_distance_m = distance_m, badge_climb_m = climb_m WHERE measured = 1;
