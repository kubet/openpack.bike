-- A ride's seconds for its analysis (internal/analysis: stream v1, gzip as uploaded), and what the
-- analysis found: the whole result (JSON), plus the ride's training load and power curve kept apart
-- for the rider's fitness and best curve. algo: the analysis version that made it (an older one is
-- made again from the stream). Both go when the ride goes.
CREATE TABLE ride_streams (
  ride_id TEXT PRIMARY KEY REFERENCES rides(id) ON DELETE CASCADE,
  version INTEGER NOT NULL,
  data    BLOB NOT NULL
);
CREATE TABLE ride_analyses (
  ride_id  TEXT PRIMARY KEY REFERENCES rides(id) ON DELETE CASCADE,
  algo     INTEGER NOT NULL,
  tss      REAL NOT NULL DEFAULT 0,
  curve    TEXT NOT NULL DEFAULT '[]',
  analysis TEXT NOT NULL,
  made_at  INTEGER NOT NULL
);
