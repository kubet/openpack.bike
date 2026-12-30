package store

import (
	"context"
	"database/sql"
	"encoding/json"
	"strconv"
	"time"
)

// RaceWindow: a lower weight counts in races once it has stood this long. WeightTypo: a weight
// held for less than this (a mistake put right) never counts.
const (
	RaceWindow = 7 * 24 * time.Hour
	WeightTypo = time.Hour
)

// WeightSet is a weight as it was set, and when (Unix ms).
type WeightSet struct {
	Kg float64
	At int64
}

// RaceWeight is the weight a race holds a rider to at `now`: the highest of the weights that stood
// during the last RaceWindow, each for at least WeightTypo (the current one counts however new). A
// rider can't drop their weight just before a race; a weight going up counts at once. `log` is in
// the order set; ok is false with nothing logged.
func RaceWeight(log []WeightSet, now time.Time) (kg float64, ok bool) {
	from, nowMs := now.Add(-RaceWindow).UnixMilli(), now.UnixMilli()
	for i, w := range log {
		until, current := nowMs, i == len(log)-1
		if !current {
			until = log[i+1].At
		}
		if until < from || (!current && until-w.At < WeightTypo.Milliseconds()) {
			continue
		}
		if !ok || w.Kg > kg {
			kg, ok = w.Kg, true
		}
	}
	return kg, ok
}

// WeightLog is a rider's weights set since RaceWindow + a day before now, and the last one before
// that (in force then), oldest first.
func (s *Store) WeightLog(ctx context.Context, userID string, now time.Time) ([]WeightSet, error) {
	since := now.Add(-RaceWindow - 24*time.Hour).UnixMilli()
	rows, err := s.db.QueryContext(ctx, `
		SELECT kg, at FROM (SELECT kg, at FROM weight_log WHERE user_id = ? AND at < ? ORDER BY at DESC, id DESC LIMIT 1)
		UNION ALL
		SELECT kg, at FROM weight_log WHERE user_id = ? AND at >= ?
		ORDER BY at`, userID, since, userID, since)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	var out []WeightSet
	for rows.Next() {
		var w WeightSet
		if err := rows.Scan(&w.Kg, &w.At); err != nil {
			return nil, err
		}
		out = append(out, w)
	}
	return out, rows.Err()
}

// logWeight keeps the weight in a settings document when it differs from the last one kept.
func logWeight(ctx context.Context, tx *sql.Tx, userID, doc string, at int64) error {
	var d map[string]json.RawMessage
	if json.Unmarshal([]byte(doc), &d) != nil {
		return nil
	}
	var text string
	if json.Unmarshal(d["op:weight"], &text) != nil {
		return nil
	}
	kg, err := strconv.ParseFloat(text, 64)
	if err != nil || !(kg >= 30 && kg <= 200) {
		return nil
	}
	var last float64
	err = tx.QueryRowContext(ctx, `SELECT kg FROM weight_log WHERE user_id = ? ORDER BY at DESC, id DESC LIMIT 1`, userID).Scan(&last)
	if err == nil && last == kg {
		return nil
	}
	_, err = tx.ExecContext(ctx, `INSERT INTO weight_log (user_id, kg, at) VALUES (?, ?, ?)`, userID, kg, at)
	return err
}
