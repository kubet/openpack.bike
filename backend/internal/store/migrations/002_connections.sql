-- Apps a rider connects (Strava, intervals.icu) and where each finished ride has been sent.

-- Credentials are sealed with the server secret (AES-GCM); `account` is what the rider sees.
CREATE TABLE connections (
  user_id    TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  provider   TEXT NOT NULL CHECK (provider IN ('strava', 'intervals')),
  secret     BLOB NOT NULL,
  account    TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  PRIMARY KEY (user_id, provider)
);

-- One row per ride and app: pending until sent, then done (with the app's id) or failed after retries.
CREATE TABLE ride_uploads (
  ride_id     TEXT NOT NULL REFERENCES rides(id) ON DELETE CASCADE,
  provider    TEXT NOT NULL,
  status      TEXT NOT NULL CHECK (status IN ('pending', 'done', 'failed')),
  external_id TEXT,
  error       TEXT,
  attempts    INTEGER NOT NULL DEFAULT 0,
  next_at     INTEGER NOT NULL,
  updated_at  INTEGER NOT NULL,
  PRIMARY KEY (ride_id, provider)
);
CREATE INDEX ride_uploads_due ON ride_uploads(status, next_at);
