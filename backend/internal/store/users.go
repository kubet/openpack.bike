package store

import (
	"context"
	"crypto/rand"
	"database/sql"
	"encoding/base32"
	"errors"
	"strings"
	"time"
)

type User struct {
	ID         string `json:"id"`
	Email      string `json:"email"`
	Name       string `json:"name"`
	Tier       string `json:"tier"`
	FriendCode string `json:"friendCode"`
	CreatedAt  int64  `json:"createdAt"`
}

// Crockford base32: no I, L, O or U, so codes read aloud and typed by hand survive.
var crockford = base32.NewEncoding("0123456789ABCDEFGHJKMNPQRSTVWXYZ").WithPadding(base32.NoPadding)

// NewID is a time-ordered id: 48 bits of Unix milliseconds, then 80 random bits.
func NewID() string {
	var b [16]byte
	ms := uint64(time.Now().UnixMilli())
	for i := 5; i >= 0; i-- {
		b[i] = byte(ms)
		ms >>= 8
	}
	rand.Read(b[6:])
	return strings.ToLower(crockford.EncodeToString(b[:]))
}

// newFriendCode is what a rider shares to be added as a friend, e.g. "K7Q2-9XMD".
func newFriendCode() string {
	var b [5]byte
	rand.Read(b[:])
	c := crockford.EncodeToString(b[:])
	return c[:4] + "-" + c[4:8]
}

const userColumns = `id, email, name, tier, friend_code, created_at`

// scanUser reads userColumns, then any extra columns the query selected after them.
func scanUser(row interface{ Scan(...any) error }, extra ...any) (User, error) {
	var u User
	err := row.Scan(append([]any{&u.ID, &u.Email, &u.Name, &u.Tier, &u.FriendCode, &u.CreatedAt}, extra...)...)
	if errors.Is(err, sql.ErrNoRows) {
		return u, ErrNotFound
	}
	return u, err
}

// UserForEmail returns the account for email, creating a free one named name when there is none.
func (s *Store) UserForEmail(ctx context.Context, email, name string) (u User, created bool, err error) {
	u, err = scanUser(s.db.QueryRowContext(ctx, `SELECT `+userColumns+` FROM users WHERE email = ?`, email))
	if err == nil || !errors.Is(err, ErrNotFound) {
		return u, false, err
	}
	for attempt := 0; attempt < 5; attempt++ {
		u = User{ID: NewID(), Email: email, Name: name, Tier: "free", FriendCode: newFriendCode(), CreatedAt: time.Now().UnixMilli()}
		_, err = s.db.ExecContext(ctx, `INSERT INTO users (`+userColumns+`) VALUES (?, ?, ?, ?, ?, ?)`, u.ID, u.Email, u.Name, u.Tier, u.FriendCode, u.CreatedAt)
		if err == nil {
			return u, true, nil
		}
		if !strings.Contains(err.Error(), "UNIQUE") {
			return u, false, err
		}
		// Either the friend code collided (retry) or the email was created meanwhile (read it).
		if existing, e := scanUser(s.db.QueryRowContext(ctx, `SELECT `+userColumns+` FROM users WHERE email = ?`, email)); e == nil {
			return existing, false, nil
		}
	}
	return u, false, err
}

func (s *Store) UserByID(ctx context.Context, id string) (User, error) {
	return scanUser(s.db.QueryRowContext(ctx, `SELECT `+userColumns+` FROM users WHERE id = ?`, id))
}

func (s *Store) UserByFriendCode(ctx context.Context, code string) (User, error) {
	return scanUser(s.db.QueryRowContext(ctx, `SELECT `+userColumns+` FROM users WHERE friend_code = ?`, strings.ToUpper(strings.TrimSpace(code))))
}

func (s *Store) SetUserName(ctx context.Context, id, name string) error {
	res, err := s.db.ExecContext(ctx, `UPDATE users SET name = ? WHERE id = ?`, name, id)
	if err != nil {
		return err
	}
	if n, _ := res.RowsAffected(); n == 0 {
		return ErrNotFound
	}
	return nil
}

// DeleteUser removes an account and everything it keeps (sessions, rides, preferences, totals,
// friendships, connected apps): the schema cascades.
func (s *Store) DeleteUser(ctx context.Context, id string) error {
	res, err := s.db.ExecContext(ctx, `DELETE FROM users WHERE id = ?`, id)
	if err != nil {
		return err
	}
	if n, _ := res.RowsAffected(); n == 0 {
		return ErrNotFound
	}
	return nil
}

// SetUserTier is how billing (later) moves a rider between plans.
func (s *Store) SetUserTier(ctx context.Context, id, tier string) error {
	_, err := s.db.ExecContext(ctx, `UPDATE users SET tier = ? WHERE id = ?`, tier, id)
	return err
}

// SetTierByEmail moves the account of this email to a plan (the owner's command, before billing);
// ErrNotFound when no account has it (none is made).
func (s *Store) SetTierByEmail(ctx context.Context, email, tier string) error {
	res, err := s.db.ExecContext(ctx, `UPDATE users SET tier = ? WHERE email = ?`, tier, strings.TrimSpace(email))
	if err != nil {
		return err
	}
	if n, _ := res.RowsAffected(); n == 0 {
		return ErrNotFound
	}
	return nil
}
