-- Two reads by index, not by scanning (a review on 10,000 riders, 285,000 rides and 3 million segment
-- efforts): the coach's history of a climb, which filtered every rider's efforts on it (280-475 ms a
-- climb, now 1), and the start's list of analyses to make again (10-15 s at every start, now under 0.4).
-- (segment_efforts_user stays: migrations only add, so an older build runs on the database as it is.)
CREATE INDEX segment_efforts_mine ON segment_efforts(user_id, map, segment, cat, at);
CREATE INDEX ride_analyses_algo ON ride_analyses(algo);
