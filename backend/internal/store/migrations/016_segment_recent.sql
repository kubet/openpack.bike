-- The day's leaders (jerseys, each room every two minutes and after each effort) and the day's
-- boards read a route's efforts since a time: by route, category and when, not every effort ever.
CREATE INDEX segment_efforts_recent ON segment_efforts(map, cat, at);
