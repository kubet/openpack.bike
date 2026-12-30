package store

import (
	"context"
	"database/sql"
	"errors"
	"time"
)

// Connection is an app a rider has connected; Secret is sealed credentials (see package connect).
type Connection struct {
	Provider  string `json:"provider"`
	Account   string `json:"account"`
	CreatedAt int64  `json:"createdAt"`
	Secret    []byte `json:"-"`
}

func (s *Store) PutConnection(ctx context.Context, userID string, c Connection) error {
	_, err := s.db.ExecContext(ctx, `INSERT INTO connections (user_id, provider, secret, account, created_at) VALUES (?, ?, ?, ?, ?)
		ON CONFLICT(user_id, provider) DO UPDATE SET secret = excluded.secret, account = excluded.account`,
		userID, c.Provider, c.Secret, c.Account, time.Now().UnixMilli())
	return err
}

// ReplaceConnectionSecret puts refreshed credentials in place of `old`, only while those are still
// the connection's: false when the rider disconnected (or connected anew) meanwhile.
func (s *Store) ReplaceConnectionSecret(ctx context.Context, userID, provider string, old, secret []byte) (bool, error) {
	res, err := s.db.ExecContext(ctx, `UPDATE connections SET secret = ? WHERE user_id = ? AND provider = ? AND secret = ?`, secret, userID, provider, old)
	if err != nil {
		return false, err
	}
	n, err := res.RowsAffected()
	return n == 1, err
}

func (s *Store) Connections(ctx context.Context, userID string) ([]Connection, error) {
	rows, err := s.db.QueryContext(ctx, `SELECT provider, account, created_at, secret FROM connections WHERE user_id = ? ORDER BY provider`, userID)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := []Connection{}
	for rows.Next() {
		var c Connection
		if err := rows.Scan(&c.Provider, &c.Account, &c.CreatedAt, &c.Secret); err != nil {
			return nil, err
		}
		out = append(out, c)
	}
	return out, rows.Err()
}

func (s *Store) Connection(ctx context.Context, userID, provider string) (Connection, error) {
	c := Connection{Provider: provider}
	err := s.db.QueryRowContext(ctx, `SELECT account, created_at, secret FROM connections WHERE user_id = ? AND provider = ?`, userID, provider).Scan(&c.Account, &c.CreatedAt, &c.Secret)
	if errors.Is(err, sql.ErrNoRows) {
		return c, ErrNotFound
	}
	return c, err
}

func (s *Store) DeleteConnection(ctx context.Context, userID, provider string) error {
	res, err := s.db.ExecContext(ctx, `DELETE FROM connections WHERE user_id = ? AND provider = ?`, userID, provider)
	if err != nil {
		return err
	}
	if n, _ := res.RowsAffected(); n == 0 {
		return ErrNotFound
	}
	return nil
}

// QueueUploads marks a finished ride to be sent to every app the rider has connected. A ride
// already queued or sent to an app is not sent again (a continued ride would be a duplicate); one
// that failed there is queued again.
func (s *Store) QueueUploads(ctx context.Context, userID, rideID string) (int64, error) {
	now := time.Now().UnixMilli()
	// Once per ride and app; one that failed (the app was down for hours) goes again when the ride is
	// finished again.
	res, err := s.db.ExecContext(ctx, `INSERT INTO ride_uploads (ride_id, provider, status, attempts, next_at, updated_at)
		SELECT ?, provider, 'pending', 0, ?, ? FROM connections WHERE user_id = ?
		ON CONFLICT(ride_id, provider) DO UPDATE SET status = 'pending', attempts = 0, error = NULL, next_at = excluded.next_at, updated_at = excluded.updated_at
		WHERE ride_uploads.status = 'failed'`, rideID, now, now, userID)
	if err != nil {
		return 0, err
	}
	return res.RowsAffected()
}

// Upload is a ride due to be sent to an app.
type Upload struct {
	RideID, UserID, Provider string
	Attempts                 int
	// ExternalID: what the app gave so far (an upload Strava is still processing).
	ExternalID string
}

// DueUploads returns up to limit uploads whose time has come.
func (s *Store) DueUploads(ctx context.Context, now time.Time, limit int) ([]Upload, error) {
	rows, err := s.db.QueryContext(ctx, `SELECT u.ride_id, r.user_id, u.provider, u.attempts, COALESCE(u.external_id, '') FROM ride_uploads u JOIN rides r ON r.id = u.ride_id
		WHERE u.status = 'pending' AND u.next_at <= ? ORDER BY u.next_at LIMIT ?`, now.UnixMilli(), limit)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	var out []Upload
	for rows.Next() {
		var u Upload
		if err := rows.Scan(&u.RideID, &u.UserID, &u.Provider, &u.Attempts, &u.ExternalID); err != nil {
			return nil, err
		}
		out = append(out, u)
	}
	return out, rows.Err()
}

// FinishUpload records a sent ride (externalID) or a failure; a failure is retried at retryAt
// unless giveUp, when it is marked failed with the reason.
func (s *Store) FinishUpload(ctx context.Context, rideID, provider, externalID string, uploadErr error, retryAt time.Time, giveUp bool) error {
	now := time.Now().UnixMilli()
	if uploadErr == nil {
		_, err := s.db.ExecContext(ctx, `UPDATE ride_uploads SET status = 'done', external_id = ?, error = NULL, attempts = attempts + 1, updated_at = ? WHERE ride_id = ? AND provider = ?`, externalID, now, rideID, provider)
		return err
	}
	status := "pending"
	if giveUp {
		status = "failed"
	}
	// (An id given so far is kept: an upload Strava is still processing is asked about again.)
	_, err := s.db.ExecContext(ctx, `UPDATE ride_uploads SET status = ?, error = ?, attempts = attempts + 1, next_at = ?, updated_at = ?, external_id = COALESCE(NULLIF(?, ''), external_id) WHERE ride_id = ? AND provider = ?`,
		status, uploadErr.Error(), retryAt.UnixMilli(), now, externalID, rideID, provider)
	return err
}

// UploadStatus is where one ride has been sent.
type UploadStatus struct {
	Provider   string `json:"provider"`
	Status     string `json:"status"`
	ExternalID string `json:"externalId,omitempty"`
	Error      string `json:"error,omitempty"`
}

// RideUploads returns the upload status of each of these rides, by ride id.
func (s *Store) RideUploads(ctx context.Context, rideIDs []string) (map[string][]UploadStatus, error) {
	out := map[string][]UploadStatus{}
	for _, id := range rideIDs {
		rows, err := s.db.QueryContext(ctx, `SELECT provider, status, COALESCE(external_id, ''), COALESCE(error, '') FROM ride_uploads WHERE ride_id = ? ORDER BY provider`, id)
		if err != nil {
			return nil, err
		}
		for rows.Next() {
			var u UploadStatus
			if err := rows.Scan(&u.Provider, &u.Status, &u.ExternalID, &u.Error); err != nil {
				rows.Close()
				return nil, err
			}
			out[id] = append(out[id], u)
		}
		rows.Close()
	}
	return out, nil
}
