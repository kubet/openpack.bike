package store

import (
	"context"
	"database/sql"
	"errors"
	"fmt"
	"strings"
	"time"
)

// SaveRideStream keeps a ride's seconds for its analysis, as uploaded (gzip) with their version.
func (s *Store) SaveRideStream(ctx context.Context, rideID string, version int, data []byte) error {
	_, err := s.db.ExecContext(ctx, `INSERT INTO ride_streams (ride_id, version, data) VALUES (?, ?, ?)
		ON CONFLICT(ride_id) DO UPDATE SET version = excluded.version, data = excluded.data`, rideID, version, data)
	return err
}

// RideStream returns the rider's ride's stream (gzip) and its version.
func (s *Store) RideStream(ctx context.Context, userID, rideID string) ([]byte, int, error) {
	var data []byte
	var version int
	err := s.db.QueryRowContext(ctx, `SELECT st.data, st.version FROM ride_streams st JOIN rides r ON r.id = st.ride_id WHERE r.user_id = ? AND r.id = ?`, userID, rideID).Scan(&data, &version)
	if errors.Is(err, sql.ErrNoRows) {
		return nil, 0, ErrNotFound
	}
	return data, version, err
}

// SaveAnalysis stores a ride's analysis: the version of the analysis that made it, the ride's
// training load and power curve (JSON) for the rider's fitness, and the whole result (JSON).
func (s *Store) SaveAnalysis(ctx context.Context, rideID string, algo int, tss float64, curve, analysis []byte) error {
	return s.tx(ctx, func(tx *sql.Tx) error {
		if _, err := tx.ExecContext(ctx, `INSERT INTO ride_analyses (ride_id, algo, tss, curve, analysis, made_at) VALUES (?, ?, ?, ?, ?, ?)
		ON CONFLICT(ride_id) DO UPDATE SET algo = excluded.algo, tss = excluded.tss, curve = excluded.curve, analysis = excluded.analysis, made_at = excluded.made_at`,
			rideID, algo, tss, string(curve), string(analysis), time.Now().UnixMilli()); err != nil {
			return err
		}
		// The load kept past the ride (migration 019).
		_, err := tx.ExecContext(ctx, `INSERT INTO ride_loads (user_id, client_id, started_at, source, tss, np, seconds)
		SELECT r.user_id, r.client_id, r.started_at, COALESCE(json_extract(?2, '$.summary.power.source'), ''), ?1, COALESCE(json_extract(?2, '$.summary.power.np'), 0),
			COALESCE(NULLIF(json_extract(?2, '$.summary.power.s'), 0), json_extract(?2, '$.summary.movingS'), 0)
		FROM rides r WHERE r.id = ?3
		ON CONFLICT(user_id, client_id) DO UPDATE SET started_at = excluded.started_at, source = excluded.source, tss = excluded.tss, np = excluded.np, seconds = excluded.seconds`,
			tss, string(analysis), rideID)
		return err
	})
}

// RideAnalysis returns the rider's ride's analysis (JSON) and the version that made it.
func (s *Store) RideAnalysis(ctx context.Context, userID, rideID string) ([]byte, int, error) {
	var doc string
	var algo int
	err := s.db.QueryRowContext(ctx, `SELECT a.analysis, a.algo FROM ride_analyses a JOIN rides r ON r.id = a.ride_id WHERE r.user_id = ? AND r.id = ?`, userID, rideID).Scan(&doc, &algo)
	if errors.Is(err, sql.ErrNoRows) {
		return nil, 0, ErrNotFound
	}
	return []byte(doc), algo, err
}

// RideLoad is one analysed ride as the rider's fitness reads it.
type RideLoad struct {
	RideID    string
	ClientID  string // the browser's id for the ride
	StartedAt int64  // Unix ms
	TSS       float64
	Curve     []byte // JSON
	Source    string // where its power came from (analysis Power.Source)
	// A ride the plan let go (RideID "kept:"): its normalized power and seconds, for a load without
	// an FTP (its summary went with it).
	NP, Seconds float64
}

// RecentAnalysis is a ride's id, start, moving time and kept analysis (JSON).
type RecentAnalysis struct {
	RideID    string
	ClientID  string // the browser's id for the ride
	StartedAt int64
	MovingS   int64
	Doc       []byte
}

// RecentAnalyses lists the rider's analysed rides started from `since` (Unix ms), newest first.
func (s *Store) RecentAnalyses(ctx context.Context, userID string, since int64) ([]RecentAnalysis, error) {
	rows, err := s.db.QueryContext(ctx, `SELECT r.id, r.client_id, r.started_at, r.moving_s, a.analysis FROM ride_analyses a JOIN rides r ON r.id = a.ride_id
		WHERE r.user_id = ? AND r.started_at >= ? ORDER BY r.started_at DESC, r.id`, userID, since)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := []RecentAnalysis{}
	for rows.Next() {
		var a RecentAnalysis
		var doc string
		if err := rows.Scan(&a.RideID, &a.ClientID, &a.StartedAt, &a.MovingS, &doc); err != nil {
			return nil, err
		}
		a.Doc = []byte(doc)
		out = append(out, a)
	}
	return out, rows.Err()
}

// RideSummary is an analysed ride's start and its analysis's summary and zones (JSON), picked out by
// SQLite: not its series, which are most of it.
type RideSummary struct {
	RideID    string
	StartedAt int64
	Summary   []byte
	Zones     []byte
}

// RideSummaries lists the rider's analysed rides' summaries and zones, all of them.
func (s *Store) RideSummaries(ctx context.Context, userID string) ([]RideSummary, error) {
	rows, err := s.db.QueryContext(ctx, `SELECT r.id, r.started_at, coalesce(json_extract(a.analysis, '$.summary'), '{}'), coalesce(json_extract(a.analysis, '$.zones'), '{}')
		FROM ride_analyses a JOIN rides r ON r.id = a.ride_id WHERE r.user_id = ?`, userID)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := []RideSummary{}
	for rows.Next() {
		var r RideSummary
		var summary, zones string
		if err := rows.Scan(&r.RideID, &r.StartedAt, &summary, &zones); err != nil {
			return nil, err
		}
		r.Summary, r.Zones = []byte(summary), []byte(zones)
		out = append(out, r)
	}
	return out, rows.Err()
}

// AnalysedRiders lists the riders with analysed rides (for the model backtest).
func (s *Store) AnalysedRiders(ctx context.Context) ([]string, error) {
	rows, err := s.db.QueryContext(ctx, `SELECT DISTINCT r.user_id FROM ride_analyses a JOIN rides r ON r.id = a.ride_id ORDER BY r.user_id`)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	var out []string
	for rows.Next() {
		var id string
		if err := rows.Scan(&id); err != nil {
			return nil, err
		}
		out = append(out, id)
	}
	return out, rows.Err()
}

// RideLoads lists the rider's analysed rides started from `since` (Unix ms), oldest first, with the
// loads kept of rides the plan let go (ride_loads).
func (s *Store) RideLoads(ctx context.Context, userID string, since int64) ([]RideLoad, error) {
	// With the kept loads of rides the plan let go (no curve: their seconds are gone; RideID "kept:"
	// and the browser's id; no summary). The source is the kept load's (the analysis's, kept with it),
	// not read from each 50 KB analysis (1,050 analysed rides: 237 ms, now 22).
	rows, err := s.db.QueryContext(ctx, `SELECT r.id, r.client_id, r.started_at, a.tss, a.curve, COALESCE(l.source, json_extract(a.analysis, '$.summary.power.source'), ''), 0, 0 FROM ride_analyses a JOIN rides r ON r.id = a.ride_id
		LEFT JOIN ride_loads l ON l.user_id = r.user_id AND l.client_id = r.client_id
		WHERE r.user_id = ?1 AND r.started_at >= ?2
		UNION ALL SELECT 'kept:' || k.client_id, k.client_id, k.started_at, k.tss, '[]', k.source, k.np, k.seconds FROM ride_loads k
		WHERE k.user_id = ?1 AND k.started_at >= ?2 AND NOT EXISTS (SELECT 1 FROM rides r WHERE r.user_id = k.user_id AND r.client_id = k.client_id)
		ORDER BY 3, 1`, userID, since)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := []RideLoad{}
	for rows.Next() {
		var l RideLoad
		var curve string
		if err := rows.Scan(&l.RideID, &l.ClientID, &l.StartedAt, &l.TSS, &curve, &l.Source, &l.NP, &l.Seconds); err != nil {
			return nil, err
		}
		l.Curve = []byte(curve)
		out = append(out, l)
	}
	return out, rows.Err()
}

// OutdatedAnalysis is a ride with a stream whose analysis an older version made, or none did.
type OutdatedAnalysis struct {
	UserID, RideID string
	StartedAt      int64
}

// outdatedSQL: OutdatedAnalyses' query (algo): the older analyses by their index, then the streams
// with none (one query over every ride with a stream scanned the rides: 10 s at 285,000).
const outdatedSQL = `SELECT r.user_id, r.id, r.started_at FROM ride_analyses a JOIN ride_streams st ON st.ride_id = a.ride_id
	JOIN rides r ON r.id = a.ride_id WHERE a.algo < ?
	UNION ALL SELECT r.user_id, r.id, r.started_at FROM ride_streams st JOIN rides r ON r.id = st.ride_id
	WHERE NOT EXISTS (SELECT 1 FROM ride_analyses a WHERE a.ride_id = st.ride_id) ORDER BY 3, 2`

// OutdatedAnalyses lists the rides whose streams have no analysis of version `algo` yet, oldest
// first.
func (s *Store) OutdatedAnalyses(ctx context.Context, algo int) ([]OutdatedAnalysis, error) {
	rows, err := s.db.QueryContext(ctx, outdatedSQL, algo)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	var out []OutdatedAnalysis
	for rows.Next() {
		var o OutdatedAnalysis
		if err := rows.Scan(&o.UserID, &o.RideID, &o.StartedAt); err != nil {
			return nil, err
		}
		out = append(out, o)
	}
	return out, rows.Err()
}

// Counts are the store's sizes, for operators (openpack-api stats): no rider's data, only how many.
func (s *Store) Counts(ctx context.Context, since int64) (map[string]int64, error) {
	out := map[string]int64{}
	for name, q := range map[string]string{
		"users":                 `SELECT count(*) FROM users`,
		"riders_with_rides":     `SELECT count(DISTINCT user_id) FROM rides`,
		"rides":                 `SELECT count(*) FROM rides`,
		"rides_recent":          `SELECT count(*) FROM rides WHERE started_at >= ?`,
		"rides_with_stream":     `SELECT count(*) FROM ride_streams`,
		"rides_recent_stream":   `SELECT count(*) FROM ride_streams st JOIN rides r ON r.id = st.ride_id WHERE r.started_at >= ?`,
		"ride_analyses":         `SELECT count(*) FROM ride_analyses`,
		"analyses_current_algo": `SELECT count(*) FROM ride_analyses WHERE algo = (SELECT max(algo) FROM ride_analyses)`,
	} {
		var n int64
		var err error
		if strings.Contains(q, "?") {
			err = s.db.QueryRowContext(ctx, q, since).Scan(&n)
		} else {
			err = s.db.QueryRowContext(ctx, q).Scan(&n)
		}
		if err != nil {
			return nil, fmt.Errorf("%s: %w", name, err)
		}
		out[name] = n
	}
	return out, nil
}
