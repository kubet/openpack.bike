-- A ride that followed a workout planned on intervals.icu: the planned event, so the upload is paired with it.
ALTER TABLE rides ADD COLUMN planned_event TEXT NOT NULL DEFAULT '';
