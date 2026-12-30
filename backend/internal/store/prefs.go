package store

import (
	"context"
	"database/sql"
	"errors"
	"time"
)

// ErrConflict: the document changed since the version the caller read.
var ErrConflict = errors.New("conflict")

// Preferences returns the rider's settings document and its version (0 and "{}" before the first save).
func (s *Store) Preferences(ctx context.Context, userID string) (doc string, version int64, err error) {
	err = s.db.QueryRowContext(ctx, `SELECT doc, version FROM preferences WHERE user_id = ?`, userID).Scan(&doc, &version)
	if errors.Is(err, sql.ErrNoRows) {
		return "{}", 0, nil
	}
	return doc, version, err
}

// PutPreferences stores doc if the stored version is still expect, and returns the new version.
// On ErrConflict the current version is returned so the caller can merge and retry.
func (s *Store) PutPreferences(ctx context.Context, userID, doc string, expect int64) (int64, error) {
	var current int64
	err := s.tx(ctx, func(tx *sql.Tx) error {
		err := tx.QueryRowContext(ctx, `SELECT version FROM preferences WHERE user_id = ?`, userID).Scan(&current)
		if err != nil && !errors.Is(err, sql.ErrNoRows) {
			return err
		}
		if current != expect {
			return ErrConflict
		}
		current++
		now := time.Now().UnixMilli()
		_, err = tx.ExecContext(ctx, `INSERT INTO preferences (user_id, doc, version, updated_at) VALUES (?, ?, ?, ?)
			ON CONFLICT(user_id) DO UPDATE SET doc = excluded.doc, version = excluded.version, updated_at = excluded.updated_at`,
			userID, doc, current, now)
		if err != nil {
			return err
		}
		// The weight in it, for races (weights.go).
		return logWeight(ctx, tx, userID, doc, now)
	})
	return current, err
}
