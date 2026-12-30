-- The moving time each ride's seconds last judged, whole: a save without them past a tenth more is
-- partial (not sent to the rider's apps). badge_moving_s held it while the badges took all of a
-- measured ride; they now take its measured seconds alone, less than the whole with any keyboard.
ALTER TABLE ride_ledger ADD COLUMN judged_moving_s INTEGER NOT NULL DEFAULT 0;
UPDATE ride_ledger SET judged_moving_s = badge_moving_s WHERE measured = 1;
