-- Accounts, sessions and what a signed-in rider keeps: preferences, rides, lifetime totals, friends.
-- Times are Unix milliseconds. Guests have no rows anywhere.

CREATE TABLE users (
  id          TEXT PRIMARY KEY,
  email       TEXT NOT NULL UNIQUE COLLATE NOCASE,
  name        TEXT NOT NULL,
  tier        TEXT NOT NULL DEFAULT 'free' CHECK (tier IN ('free', 'paid')),
  friend_code TEXT NOT NULL UNIQUE,
  created_at  INTEGER NOT NULL
);

-- A session is a random token held in an HttpOnly cookie; only its SHA-256 is stored.
CREATE TABLE sessions (
  token_hash BLOB PRIMARY KEY,
  user_id    TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  created_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL
);
CREATE INDEX sessions_user ON sessions(user_id);
CREATE INDEX sessions_expires ON sessions(expires_at);

-- One pending sign-in code per email: an HMAC of the code, never the code.
CREATE TABLE login_codes (
  email      TEXT PRIMARY KEY COLLATE NOCASE,
  code_hash  BLOB NOT NULL,
  expires_at INTEGER NOT NULL,
  attempts   INTEGER NOT NULL DEFAULT 0
);

-- The client's settings as one JSON document, versioned so two devices can't silently overwrite each other.
CREATE TABLE preferences (
  user_id    TEXT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  doc        TEXT NOT NULL,
  version    INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);

-- A saved ride's summary; its FIT file lives in ride_files. expires_at is NULL on plans that keep rides.
-- client_id is the browser's id for the ride: saving it again as it goes on replaces it.
CREATE TABLE rides (
  id         TEXT PRIMARY KEY,
  user_id    TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  client_id  TEXT NOT NULL,
  route_key  TEXT NOT NULL,
  route_name TEXT NOT NULL,
  started_at INTEGER NOT NULL,
  moving_s   INTEGER NOT NULL,
  distance_m REAL NOT NULL,
  climb_m    REAL NOT NULL,
  energy_kj  REAL NOT NULL,
  laps       INTEGER NOT NULL,
  fit_bytes  INTEGER NOT NULL,
  created_at INTEGER NOT NULL,
  expires_at INTEGER,
  UNIQUE (user_id, client_id)
);
CREATE INDEX rides_user_started ON rides(user_id, started_at DESC);
CREATE INDEX rides_expires ON rides(expires_at) WHERE expires_at IS NOT NULL;

CREATE TABLE ride_files (
  ride_id TEXT PRIMARY KEY REFERENCES rides(id) ON DELETE CASCADE,
  fit     BLOB NOT NULL
);

-- Lifetime progress: kept when old rides expire, so levels and streak totals never reset.
CREATE TABLE totals (
  user_id    TEXT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  rides      INTEGER NOT NULL DEFAULT 0,
  moving_s   INTEGER NOT NULL DEFAULT 0,
  distance_m REAL NOT NULL DEFAULT 0,
  climb_m    REAL NOT NULL DEFAULT 0,
  energy_kj  REAL NOT NULL DEFAULT 0
);

-- (user, friend, pending) is a request from user to friend; an accepted friendship is two accepted rows.
CREATE TABLE friendships (
  user_id    TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  friend_id  TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  state      TEXT NOT NULL CHECK (state IN ('pending', 'accepted')),
  created_at INTEGER NOT NULL,
  PRIMARY KEY (user_id, friend_id),
  CHECK (user_id <> friend_id)
);
CREATE INDEX friendships_friend ON friendships(friend_id, state);
