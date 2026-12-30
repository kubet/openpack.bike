-- Weekly streaks: consecutive weeks with a ride, kept with the lifetime totals (rides themselves expire).
ALTER TABLE totals ADD COLUMN streak_weeks INTEGER NOT NULL DEFAULT 0;
ALTER TABLE totals ADD COLUMN best_streak INTEGER NOT NULL DEFAULT 0;
ALTER TABLE totals ADD COLUMN last_week INTEGER NOT NULL DEFAULT 0;
