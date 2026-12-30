-- A signed-in rider's weight as it was set (from the synced settings), for races: a weight counts
-- in a race once it has stood a while (weights.go RaceWeight). kg: as set; at: when (Unix ms).
CREATE TABLE weight_log (
  id      INTEGER PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  kg      REAL NOT NULL,
  at      INTEGER NOT NULL
);
CREATE INDEX weight_log_user ON weight_log(user_id, at);
