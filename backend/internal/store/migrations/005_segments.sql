-- Timed segment efforts for the boards: a signed-in rider's official times (the room's clock), the
-- ones the board counts (a trainer's verified by the honest-numbers check, or the keyboard
-- category's). cat: 'trainer' or 'kb'. at: when it was ridden (Unix ms).
CREATE TABLE segment_efforts (
  id      INTEGER PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  map     TEXT NOT NULL,
  segment TEXT NOT NULL,
  cat     TEXT NOT NULL CHECK (cat IN ('trainer', 'kb')),
  ms      REAL NOT NULL,
  at      INTEGER NOT NULL
);
CREATE INDEX segment_efforts_board ON segment_efforts(map, segment, cat, ms);
CREATE INDEX segment_efforts_user ON segment_efforts(user_id);
