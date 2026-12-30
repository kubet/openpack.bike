-- Route badges: the catalog routes a signed-in rider rode whole on measured power, as the room
-- measured it (game/routes.go), once each: when first, and the XP it earned then (the route's
-- kilometres and climbing again, progress.RouteXP), kept as it was.
CREATE TABLE route_badges (
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  map     TEXT NOT NULL,
  at      INTEGER NOT NULL,
  xp      INTEGER NOT NULL,
  PRIMARY KEY (user_id, map)
);
