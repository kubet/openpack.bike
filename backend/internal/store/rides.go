package store

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"time"

	"openpack/backend/internal/progress"
)

// Ride is a saved ride's summary. Its FIT file is fetched separately.
type Ride struct {
	ID        string  `json:"id"`
	ClientID  string  `json:"clientId"`
	RouteKey  string  `json:"routeKey"`
	RouteName string  `json:"routeName"`
	StartedAt int64   `json:"startedAt"`
	MovingS   int64   `json:"movingSeconds"`
	DistanceM float64 `json:"distanceMeters"`
	ClimbM    float64 `json:"climbMeters"`
	EnergyKJ  float64 `json:"energyKilojoules"`
	Laps      int64   `json:"laps"`
	FitBytes  int64   `json:"fitBytes"`
	CreatedAt int64   `json:"createdAt"`
	ExpiresAt *int64  `json:"expiresAt,omitempty"`
	// The intervals.icu planned workout this ride followed (its event id), if any.
	PlannedEvent string `json:"plannedEvent,omitempty"`
	// Races: the races it held as the game recorded them (JSON, checked by the API), if any.
	Races json.RawMessage `json:"races,omitempty"`
	// TZOffsetMin: the rider's UTC offset as the ride began (minutes east): their week for the streak.
	TZOffsetMin int64 `json:"-"`
	// Measured: pedalled on a trainer or power meter (90 % of its pedalled seconds) or outdoors, as
	// the API found it: the ride counts toward the badges and goes to the rider's apps. KeepMeasured:
	// saved without its seconds, the ride stays as it was found before (a new one: not measured).
	Measured     bool `json:"-"`
	KeepMeasured bool `json:"-"`
	// Badge: a measured ride's part on a trainer or power meter, as its seconds found it: what it
	// adds to the badges' sums (nil: all of it).
	Badge *progress.Ridden `json:"-"`
	// Partial: kept measured without its seconds, and grown past the time they judged by more than a
	// tenth of its time (their part alone counts toward the badges; the ride isn't sent to the apps).
	Partial bool `json:"-"`
}

// Totals is a rider's lifetime progress, kept when old rides expire.
type Totals struct {
	Rides     int64   `json:"rides"`
	MovingS   int64   `json:"movingSeconds"`
	DistanceM float64 `json:"distanceMeters"`
	ClimbM    float64 `json:"climbMeters"`
	EnergyKJ  float64 `json:"energyKilojoules"`
	// Consecutive weeks with a ride (as of the last ride), the longest run, and the last ride's week,
	// in the rider's own weeks (TZOffsetMin: the last ride's UTC offset, minutes east).
	StreakWeeks int64 `json:"-"`
	BestStreak  int64 `json:"-"`
	LastWeek    int64 `json:"-"`
	TZOffsetMin int64 `json:"-"`
	// The same sums over the measured rides' measured parts (Ride.Measured, Ride.Badge): what the
	// badges count.
	Badge progress.Ridden `json:"-"`
}

const rideColumns = `id, client_id, route_key, route_name, started_at, moving_s, distance_m, climb_m, energy_kj, laps, fit_bytes, created_at, expires_at, planned_event, races, measured`

// racesColumn: a ride's races as stored (NULL: none).
func racesColumn(races json.RawMessage) any {
	if len(races) == 0 {
		return nil
	}
	return string(races)
}

func scanRide(row interface{ Scan(...any) error }) (Ride, error) {
	var r Ride
	var expires sql.NullInt64
	var races sql.NullString
	err := row.Scan(&r.ID, &r.ClientID, &r.RouteKey, &r.RouteName, &r.StartedAt, &r.MovingS, &r.DistanceM, &r.ClimbM, &r.EnergyKJ, &r.Laps, &r.FitBytes, &r.CreatedAt, &expires, &r.PlannedEvent, &races, &r.Measured)
	if races.Valid && races.String != "" {
		r.Races = json.RawMessage(races.String)
	}
	if errors.Is(err, sql.ErrNoRows) {
		return r, ErrNotFound
	}
	if expires.Valid {
		r.ExpiresAt = &expires.Int64
	}
	return r, err
}

// SaveRide stores a ride, or replaces it when this client saved it before (a ride saved again as it
// went on), moving the lifetime totals by the difference. keepDays > 0 makes the ride expire that long
// after it started; keepRides > 0 keeps only that many of the rider's newest rides. It returns the
// stored ride and how many older rides were let go to stay within keepRides.
func (s *Store) SaveRide(ctx context.Context, userID string, r Ride, fit []byte, keepDays, keepRides int) (Ride, int64, error) {
	var evicted int64
	err := s.tx(ctx, func(tx *sql.Tx) error {
		now := time.Now()
		r.FitBytes, r.CreatedAt, r.ExpiresAt = int64(len(fit)), now.UnixMilli(), nil
		if keepDays > 0 {
			expires := time.UnixMilli(r.StartedAt).Add(time.Duration(keepDays) * 24 * time.Hour).UnixMilli()
			r.ExpiresAt = &expires
		}
		old, err := scanRide(tx.QueryRowContext(ctx, `SELECT `+rideColumns+` FROM rides WHERE user_id = ? AND client_id = ?`, userID, r.ClientID))
		fresh := errors.Is(err, ErrNotFound)
		if err != nil && !fresh {
			return err
		}
		// What the totals already hold of this ride: the ledger outlives the ride (deleted, expired,
		// let go), so the same ride again moves them only by its difference.
		var held Ride
		var added progress.Ridden
		var judged int64
		err = tx.QueryRowContext(ctx, `SELECT moving_s, distance_m, climb_m, energy_kj, measured, badge_moving_s, badge_distance_m, badge_climb_m, judged_moving_s FROM ride_ledger WHERE user_id = ? AND client_id = ?`, userID, r.ClientID).
			Scan(&held.MovingS, &held.DistanceM, &held.ClimbM, &held.EnergyKJ, &held.Measured, &added.MovingS, &added.DistanceM, &added.ClimbM, &judged)
		counted := err == nil
		if err != nil && !errors.Is(err, sql.ErrNoRows) {
			return err
		}
		if held.Measured {
			added.Rides = 1
		}
		if r.KeepMeasured {
			r.Measured = held.Measured
		}
		// The badges' part: the measured part of a ride judged by its seconds; kept without them, no
		// more than the part they judged, and partial past a tenth more than the time they judged.
		adds := measuredPart(r)
		if r.KeepMeasured {
			// (At least the part it holds: a row an older build wrote after 021, its judged time 0 or
			// older, keeps the whole judged time there.)
			judged = min(max(judged, added.MovingS), r.MovingS)
		} else {
			judged = r.MovingS
		}
		if r.KeepMeasured && r.Measured {
			adds = progress.Ridden{Rides: 1, MovingS: min(r.MovingS, added.MovingS), DistanceM: min(r.DistanceM, added.DistanceM), ClimbM: min(r.ClimbM, added.ClimbM)}
			r.Partial = float64(judged) < .9*float64(r.MovingS)
		}
		if fresh {
			r.ID = NewID()
			_, err = tx.ExecContext(ctx, `INSERT INTO rides (user_id, `+rideColumns+`) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
				userID, r.ID, r.ClientID, r.RouteKey, r.RouteName, r.StartedAt, r.MovingS, r.DistanceM, r.ClimbM, r.EnergyKJ, r.Laps, r.FitBytes, r.CreatedAt, r.ExpiresAt, r.PlannedEvent, racesColumn(r.Races), r.Measured)
		} else {
			r.ID = old.ID
			_, err = tx.ExecContext(ctx, `UPDATE rides SET route_key = ?, route_name = ?, started_at = ?, moving_s = ?, distance_m = ?, climb_m = ?, energy_kj = ?, laps = ?, fit_bytes = ?, created_at = ?, expires_at = ?, planned_event = ?, races = ?, measured = ? WHERE id = ?`,
				r.RouteKey, r.RouteName, r.StartedAt, r.MovingS, r.DistanceM, r.ClimbM, r.EnergyKJ, r.Laps, r.FitBytes, r.CreatedAt, r.ExpiresAt, r.PlannedEvent, racesColumn(r.Races), r.Measured, r.ID)
		}
		if err != nil {
			return err
		}
		if _, err = tx.ExecContext(ctx, `INSERT INTO ride_files (ride_id, fit) VALUES (?, ?) ON CONFLICT(ride_id) DO UPDATE SET fit = excluded.fit`, r.ID, fit); err != nil {
			return err
		}
		count := int64(1)
		if counted {
			count = 0
		}
		// The badges' sums move by what the ride adds to them now less what it added before (a ride
		// that turned to the keyboard as it went on takes its part back out).
		if _, err = tx.ExecContext(ctx, `INSERT INTO totals (user_id, rides, moving_s, distance_m, climb_m, energy_kj, badge_rides, badge_moving_s, badge_distance_m, badge_climb_m) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
			ON CONFLICT(user_id) DO UPDATE SET rides = rides + excluded.rides, moving_s = moving_s + excluded.moving_s,
			distance_m = distance_m + excluded.distance_m, climb_m = climb_m + excluded.climb_m, energy_kj = energy_kj + excluded.energy_kj,
			badge_rides = badge_rides + excluded.badge_rides, badge_moving_s = badge_moving_s + excluded.badge_moving_s,
			badge_distance_m = badge_distance_m + excluded.badge_distance_m, badge_climb_m = badge_climb_m + excluded.badge_climb_m`,
			userID, count, r.MovingS-held.MovingS, r.DistanceM-held.DistanceM, r.ClimbM-held.ClimbM, r.EnergyKJ-held.EnergyKJ,
			adds.Rides-added.Rides, adds.MovingS-added.MovingS, adds.DistanceM-added.DistanceM, adds.ClimbM-added.ClimbM); err != nil {
			return err
		}
		if _, err = tx.ExecContext(ctx, `INSERT INTO ride_ledger (user_id, client_id, moving_s, distance_m, climb_m, energy_kj, measured, badge_moving_s, badge_distance_m, badge_climb_m, judged_moving_s) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
			ON CONFLICT(user_id, client_id) DO UPDATE SET moving_s = excluded.moving_s, distance_m = excluded.distance_m, climb_m = excluded.climb_m,
			energy_kj = excluded.energy_kj, measured = excluded.measured, badge_moving_s = excluded.badge_moving_s, badge_distance_m = excluded.badge_distance_m,
			badge_climb_m = excluded.badge_climb_m, judged_moving_s = excluded.judged_moving_s`, userID, r.ClientID, r.MovingS, r.DistanceM, r.ClimbM, r.EnergyKJ, r.Measured, adds.MovingS, adds.DistanceM, adds.ClimbM, judged); err != nil {
			return err
		}
		// The ride's week among the rider's weeks ridden (in their own weeks: its UTC offset, kept as
		// the rider's last), and the streak read from them: a ride added late mends it (counting
		// forward, a week before the last reset it to 1 for good).
		if !counted {
			if _, err = tx.ExecContext(ctx, `UPDATE totals SET tz_offset_min = ? WHERE user_id = ?`, r.TZOffsetMin, userID); err != nil {
				return err
			}
		}
		week := progress.Week(time.UnixMilli(r.StartedAt + r.TZOffsetMin*60_000))
		if _, err = tx.ExecContext(ctx, `INSERT INTO ride_weeks (user_id, week, measured) VALUES (?, ?, ?)
			ON CONFLICT(user_id, week) DO UPDATE SET measured = MAX(measured, excluded.measured)`, userID, week, r.Measured); err != nil {
			return err
		}
		if err = rereadStreak(ctx, tx, userID); err != nil {
			return err
		}
		if keepRides > 0 {
			res, err := tx.ExecContext(ctx, `DELETE FROM rides WHERE user_id = ? AND id NOT IN
				(SELECT id FROM rides WHERE user_id = ? ORDER BY started_at DESC, id DESC LIMIT ?)`, userID, userID, keepRides)
			if err != nil {
				return err
			}
			evicted, _ = res.RowsAffected()
		}
		return nil
	})
	return r, evicted, err
}

// rereadStreak sets the rider's streak from their weeks ridden: the run up to the last, and the
// longest (never below what it was: weeks before ride_weeks began are in it).
func rereadStreak(ctx context.Context, tx *sql.Tx, userID string) error {
	rows, err := tx.QueryContext(ctx, `SELECT week FROM ride_weeks WHERE user_id = ? ORDER BY week`, userID)
	if err != nil {
		return err
	}
	var weeks []int64
	for rows.Next() {
		var w int64
		if err := rows.Scan(&w); err != nil {
			rows.Close()
			return err
		}
		weeks = append(weeks, w)
	}
	rows.Close()
	if err := rows.Err(); err != nil {
		return err
	}
	current, last, best := progress.Streaks(weeks)
	_, err = tx.ExecContext(ctx, `UPDATE totals SET streak_weeks = ?, last_week = ?, best_streak = MAX(best_streak, ?) WHERE user_id = ?`, current, last, best, userID)
	return err
}

// measuredPart is what a ride adds to the badges' sums: its measured part (Badge, else all of it)
// when measured, else nothing.
func measuredPart(r Ride) progress.Ridden {
	if !r.Measured {
		return progress.Ridden{}
	}
	if r.Badge != nil {
		return progress.Ridden{Rides: 1, MovingS: r.Badge.MovingS, DistanceM: r.Badge.DistanceM, ClimbM: r.Badge.ClimbM}
	}
	return progress.Ridden{Rides: 1, MovingS: r.MovingS, DistanceM: r.DistanceM, ClimbM: r.ClimbM}
}

// Ridden is a ride's start (Unix ms) and its moving seconds.
type Ridden struct {
	At int64 `json:"at"`
	S  int64 `json:"s"`
}

// MeasuredSince lists the rides the rider pedalled (on a trainer, a power meter or outdoors: the
// measured ones) started from `since` (Unix ms), oldest first.
func (s *Store) MeasuredSince(ctx context.Context, userID string, since int64) ([]Ridden, error) {
	rows, err := s.db.QueryContext(ctx, `SELECT started_at, moving_s FROM rides WHERE user_id = ? AND measured = 1 AND started_at >= ? ORDER BY started_at LIMIT 500`, userID, since)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := []Ridden{}
	for rows.Next() {
		var r Ridden
		if err := rows.Scan(&r.At, &r.S); err != nil {
			return nil, err
		}
		out = append(out, r)
	}
	return out, rows.Err()
}

// Rides lists the rider's rides, newest first, started before `before` (Unix ms; 0 = now).
func (s *Store) Rides(ctx context.Context, userID string, before int64, limit int) ([]Ride, error) {
	if before <= 0 {
		before = 1 << 62
	}
	rows, err := s.db.QueryContext(ctx, `SELECT `+rideColumns+` FROM rides WHERE user_id = ? AND started_at < ? ORDER BY started_at DESC, id DESC LIMIT ?`, userID, before, limit)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := []Ride{}
	for rows.Next() {
		r, err := scanRide(rows)
		if err != nil {
			return nil, err
		}
		out = append(out, r)
	}
	return out, rows.Err()
}

func (s *Store) Ride(ctx context.Context, userID, id string) (Ride, error) {
	return scanRide(s.db.QueryRowContext(ctx, `SELECT `+rideColumns+` FROM rides WHERE user_id = ? AND id = ?`, userID, id))
}

// RideFIT returns the ride's FIT file.
func (s *Store) RideFIT(ctx context.Context, userID, id string) ([]byte, error) {
	var fit []byte
	err := s.db.QueryRowContext(ctx, `SELECT f.fit FROM ride_files f JOIN rides r ON r.id = f.ride_id WHERE r.user_id = ? AND r.id = ?`, userID, id).Scan(&fit)
	if errors.Is(err, sql.ErrNoRows) {
		return nil, ErrNotFound
	}
	return fit, err
}

// DeleteRide removes a ride; lifetime totals keep it (they record what was ridden). Its training
// load goes with it (the rider took it out of their fitness); one the plan lets go stays.
func (s *Store) DeleteRide(ctx context.Context, userID, id string) error {
	return s.tx(ctx, func(tx *sql.Tx) error {
		if _, err := tx.ExecContext(ctx, `DELETE FROM ride_loads WHERE user_id = ?1 AND client_id = (SELECT client_id FROM rides WHERE user_id = ?1 AND id = ?2)`, userID, id); err != nil {
			return err
		}
		res, err := tx.ExecContext(ctx, `DELETE FROM rides WHERE user_id = ? AND id = ?`, userID, id)
		if err != nil {
			return err
		}
		if n, _ := res.RowsAffected(); n == 0 {
			return ErrNotFound
		}
		return nil
	})
}

func (s *Store) Totals(ctx context.Context, userID string) (Totals, error) {
	var t Totals
	err := s.db.QueryRowContext(ctx, `SELECT rides, moving_s, distance_m, climb_m, energy_kj, streak_weeks, best_streak, last_week, tz_offset_min,
		badge_rides, badge_moving_s, badge_distance_m, badge_climb_m FROM totals WHERE user_id = ?`, userID).
		Scan(&t.Rides, &t.MovingS, &t.DistanceM, &t.ClimbM, &t.EnergyKJ, &t.StreakWeeks, &t.BestStreak, &t.LastWeek, &t.TZOffsetMin,
			&t.Badge.Rides, &t.Badge.MovingS, &t.Badge.DistanceM, &t.Badge.ClimbM)
	if errors.Is(err, sql.ErrNoRows) {
		return t, nil
	}
	return t, err
}

// SweepRides deletes rides past their expiry and returns how many went.
func (s *Store) SweepRides(ctx context.Context, now time.Time) (int64, error) {
	res, err := s.db.ExecContext(ctx, `DELETE FROM rides WHERE expires_at IS NOT NULL AND expires_at <= ?`, now.UnixMilli())
	if err != nil {
		return 0, err
	}
	return res.RowsAffected()
}

// RideSums adds up the rider's rides started in [since, until) (Unix ms): what Ask's totals read.
func (s *Store) RideSums(ctx context.Context, userID string, since, until int64) (Totals, error) {
	var t Totals
	err := s.db.QueryRowContext(ctx, `SELECT COUNT(*), COALESCE(SUM(moving_s), 0), COALESCE(SUM(distance_m), 0), COALESCE(SUM(climb_m), 0), COALESCE(SUM(energy_kj), 0)
		FROM rides WHERE user_id = ? AND started_at >= ? AND started_at < ?`, userID, since, until).Scan(&t.Rides, &t.MovingS, &t.DistanceM, &t.ClimbM, &t.EnergyKJ)
	return t, err
}

// EnergySums is the work pedalled in the rider's rides started in [since, until) (Unix ms), and how
// many rides that is: the analysis's kJ of power from a meter or a trainer (measured, estimated, or
// the measured seconds of a mixed ride), never keyboard watts (a ride's own energy counts them).
func (s *Store) EnergySums(ctx context.Context, userID string, since, until int64) (float64, int64, error) {
	var kj float64
	var n int64
	err := s.db.QueryRowContext(ctx, `SELECT COALESCE(SUM(json_extract(a.analysis, '$.summary.power.kj')), 0), COUNT(*) FROM rides r JOIN ride_analyses a ON a.ride_id = r.id
		WHERE r.user_id = ? AND r.started_at >= ? AND r.started_at < ? AND json_extract(a.analysis, '$.summary.power.kj') > 0
		AND json_extract(a.analysis, '$.summary.power.source') IN ('measured', 'mixed', 'estimated')`, userID, since, until).Scan(&kj, &n)
	return kj, n, err
}

// scanAlso scans a row's ride and one more column after it.
type scanAlso struct {
	row  *sql.Row
	also any
}

func (s scanAlso) Scan(dest ...any) error { return s.row.Scan(append(dest, s.also)...) }

// RideRecordBy are the rides' columns a record is the most of.
var RideRecordBy = map[string]string{"distance": "distance_m", "time": "moving_s", "climb": "climb_m", "energy": "energy_kj"}

// RideRecord is the rider's ride started in [since, until) with the most of `by` (RideRecordBy's
// keys), the earliest of equals; ErrNotFound when there's none.
func (s *Store) RideRecord(ctx context.Context, userID, by string, since, until int64) (Ride, error) {
	col, ok := RideRecordBy[by]
	if !ok {
		return Ride{}, ErrNotFound
	}
	var r Ride
	var err error
	if by == "energy" {
		// The most pedalled work: its analysis's (the power meter's or trainer's seconds, never the
		// keyboard watts the game used), as the energy totals count it (the ride's own energy has
		// the keyboard's in it: 666 kJ for a ride of 138 pedalled).
		var kj float64
		row := s.db.QueryRowContext(ctx, `SELECT `+rideColumns+`, json_extract(a.analysis, '$.summary.power.kj') AS kj FROM rides JOIN ride_analyses a ON a.ride_id = rides.id
			WHERE user_id = ? AND started_at >= ? AND started_at < ? AND json_extract(a.analysis, '$.summary.power.source') IN ('measured', 'mixed', 'estimated')
			AND json_extract(a.analysis, '$.summary.power.kj') > 0 ORDER BY kj DESC, started_at, id LIMIT 1`, userID, since, until)
		r, err = scanRide(scanAlso{row, &kj})
		r.EnergyKJ = kj
	} else {
		r, err = scanRide(s.db.QueryRowContext(ctx, `SELECT `+rideColumns+` FROM rides WHERE user_id = ? AND started_at >= ? AND started_at < ? AND `+col+` > 0
		ORDER BY `+col+` DESC, started_at, id LIMIT 1`, userID, since, until))
	}
	if errors.Is(err, sql.ErrNoRows) {
		return Ride{}, ErrNotFound
	}
	return r, err
}
