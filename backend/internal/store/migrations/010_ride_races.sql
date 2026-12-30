-- The races a ride held, as the game recorded them for the rider (JSON: when, how far, the time,
-- the place of how many, the category, the honest-numbers verdict): their own ride's history, shown
-- on any device. NULL: none.
ALTER TABLE rides ADD COLUMN races TEXT;
