-- A rider's weeks run Monday to Sunday in their own time (the weekly goal's), not UTC's: each ride
-- brings its UTC offset, kept here as the rider's last, so the streak and its "now" agree with it.
ALTER TABLE totals ADD COLUMN tz_offset_min INTEGER NOT NULL DEFAULT 0;
