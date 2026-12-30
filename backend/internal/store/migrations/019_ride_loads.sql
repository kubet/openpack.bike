-- What the rider's fitness reads of each analysed ride, kept when the plan lets the ride go (60 days,
-- or past its ride count): its start, where its power came from, its training load, and its
-- normalized power and seconds for a load without an FTP (from the power model). Fitness, fatigue
-- and form run over 180 days, and a free plan's fell as its rides expired though the training
-- hadn't. Nothing else of the ride is kept. A ride the rider deletes takes it along; a deleted
-- account all of them.
CREATE TABLE ride_loads (
  user_id    TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  client_id  TEXT NOT NULL,
  started_at INTEGER NOT NULL,
  source     TEXT NOT NULL DEFAULT '',
  tss        REAL NOT NULL DEFAULT 0,
  np         REAL NOT NULL DEFAULT 0,
  seconds    REAL NOT NULL DEFAULT 0,
  PRIMARY KEY (user_id, client_id)
);
INSERT OR IGNORE INTO ride_loads (user_id, client_id, started_at, source, tss, np, seconds)
  SELECT r.user_id, r.client_id, r.started_at, COALESCE(json_extract(a.analysis, '$.summary.power.source'), ''), a.tss,
    COALESCE(json_extract(a.analysis, '$.summary.power.np'), 0),
    COALESCE(NULLIF(json_extract(a.analysis, '$.summary.power.s'), 0), json_extract(a.analysis, '$.summary.movingS'), 0)
  FROM ride_analyses a JOIN rides r ON r.id = a.ride_id;
