package store

import (
	"context"
	"database/sql"
	"errors"
	"time"
)

// ErrLocked: too many wrong sign-in codes; the rider must ask for a new one.
var ErrLocked = errors.New("locked")

func (s *Store) CreateSession(ctx context.Context, tokenHash []byte, userID string, ttl time.Duration) error {
	now := time.Now()
	_, err := s.db.ExecContext(ctx, `INSERT INTO sessions (token_hash, user_id, created_at, expires_at) VALUES (?, ?, ?, ?)`,
		tokenHash, userID, now.UnixMilli(), now.Add(ttl).UnixMilli())
	return err
}

// SessionUser returns the user a live session belongs to, sliding its expiry forward once a day.
func (s *Store) SessionUser(ctx context.Context, tokenHash []byte, ttl time.Duration) (User, error) {
	var expires int64
	u, err := scanUser(s.db.QueryRowContext(ctx, `SELECT u.id, u.email, u.name, u.tier, u.friend_code, u.created_at, s.expires_at
		FROM sessions s JOIN users u ON u.id = s.user_id WHERE s.token_hash = ?`, tokenHash), &expires)
	if err != nil {
		return u, err
	}
	now := time.Now()
	if expires <= now.UnixMilli() {
		return User{}, ErrNotFound
	}
	if renewed := now.Add(ttl).UnixMilli(); renewed-expires > int64(24*time.Hour/time.Millisecond) {
		s.db.ExecContext(ctx, `UPDATE sessions SET expires_at = ? WHERE token_hash = ?`, renewed, tokenHash)
	}
	return u, nil
}

func (s *Store) DeleteSession(ctx context.Context, tokenHash []byte) error {
	_, err := s.db.ExecContext(ctx, `DELETE FROM sessions WHERE token_hash = ?`, tokenHash)
	return err
}

// PutLoginCode replaces any pending code for email.
func (s *Store) PutLoginCode(ctx context.Context, email string, codeHash []byte, ttl time.Duration) error {
	_, err := s.db.ExecContext(ctx, `INSERT INTO login_codes (email, code_hash, expires_at, attempts) VALUES (?, ?, ?, 0)
		ON CONFLICT(email) DO UPDATE SET code_hash = excluded.code_hash, expires_at = excluded.expires_at, attempts = 0`,
		email, codeHash, time.Now().Add(ttl).UnixMilli())
	return err
}

// CheckLoginCode spends the pending code for email when matches accepts it, and counts a wrong try
// otherwise; after maxAttempts wrong tries the code is dead (ErrLocked). ErrNotFound: no live code.
func (s *Store) CheckLoginCode(ctx context.Context, email string, matches func(codeHash []byte) bool, maxAttempts int) (bool, error) {
	ok := false
	err := s.tx(ctx, func(tx *sql.Tx) error {
		var hash []byte
		var expires int64
		var attempts int
		err := tx.QueryRowContext(ctx, `SELECT code_hash, expires_at, attempts FROM login_codes WHERE email = ?`, email).Scan(&hash, &expires, &attempts)
		if errors.Is(err, sql.ErrNoRows) || (err == nil && expires <= time.Now().UnixMilli()) {
			return ErrNotFound
		}
		if err != nil {
			return err
		}
		if attempts >= maxAttempts {
			return ErrLocked
		}
		if matches(hash) {
			ok = true
			_, err = tx.ExecContext(ctx, `DELETE FROM login_codes WHERE email = ?`, email)
			return err
		}
		_, err = tx.ExecContext(ctx, `UPDATE login_codes SET attempts = attempts + 1 WHERE email = ?`, email)
		return err
	})
	return ok, err
}

// SweepAuth drops expired sessions and sign-in codes.
func (s *Store) SweepAuth(ctx context.Context) error {
	now := time.Now().UnixMilli()
	if _, err := s.db.ExecContext(ctx, `DELETE FROM sessions WHERE expires_at <= ?`, now); err != nil {
		return err
	}
	_, err := s.db.ExecContext(ctx, `DELETE FROM login_codes WHERE expires_at <= ?`, now)
	return err
}
