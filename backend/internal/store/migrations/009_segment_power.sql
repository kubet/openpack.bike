-- A segment effort's power and drafting (Segment Lab): its mean measured power (W, a trainer's or
-- power meter's; none on the keyboard) and the share of it ridden in a draft (%). Efforts kept
-- before this have neither, and aren't on the solo boards.
ALTER TABLE segment_efforts ADD COLUMN avg_w REAL;
ALTER TABLE segment_efforts ADD COLUMN draft_pct REAL;
