-- Scheduled rides: a race or a group ride on a route at a set time, in a private room of its own
-- (room: its code), created by a signed-in rider; event_riders: who said they're in.
CREATE TABLE events (
  id         TEXT PRIMARY KEY,
  creator    TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  map        TEXT NOT NULL,
  kind       TEXT NOT NULL CHECK (kind IN ('race', 'group')),
  distance   REAL NOT NULL DEFAULT 0,
  together   INTEGER NOT NULL DEFAULT 0,
  start_at   INTEGER NOT NULL,
  room       TEXT NOT NULL UNIQUE,
  created_at INTEGER NOT NULL
);
CREATE INDEX events_start ON events(start_at);
CREATE TABLE event_riders (
  event_id TEXT NOT NULL REFERENCES events(id) ON DELETE CASCADE,
  user_id  TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  at       INTEGER NOT NULL,
  PRIMARY KEY (event_id, user_id)
);
