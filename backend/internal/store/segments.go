package store

import (
	"context"
	"database/sql"
	"errors"
	"time"
)

// BoardRow is a rider's best time on a segment as a board shows it.
type BoardRow struct {
	Rank int     `json:"rank"`
	Name string  `json:"name"`
	Ms   float64 `json:"ms"`
	At   int64   `json:"at"`
	You  bool    `json:"you,omitempty"`
}

// Board is a segment's best times, one a rider: the top ones, how many riders it has, and the
// asking rider's own place when they are on it.
type Board struct {
	Rows   []BoardRow `json:"rows"`
	Riders int        `json:"riders"`
	You    *BoardRow  `json:"you,omitempty"`
}

// JerseyWindow: a segment's jersey goes to its fastest over this long (the day's board).
const JerseyWindow = 24 * time.Hour

// SoloDraftPct: an effort ridden in a draft less than this share of the time (%) is solo.
const SoloDraftPct = 10.0

// AddSegmentEffort keeps an official segment time for the boards (cat: "trainer" or "kb"), with
// its mean measured power and the share ridden in a draft when known (nil: not).
func (s *Store) AddSegmentEffort(ctx context.Context, userID, mapName, segment, cat string, ms float64, at int64, avgW, draftPct *float64) error {
	_, err := s.db.ExecContext(ctx, `INSERT INTO segment_efforts (user_id, map, segment, cat, ms, at, avg_w, draft_pct) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`, userID, mapName, segment, cat, ms, at, avgW, draftPct)
	return err
}

// SegmentTime is one of a rider's times on a segment: how long (ms), at what mean measured power
// (nil: not known), when (Unix ms).
type SegmentTime struct {
	Ms   float64
	AvgW *float64
	At   int64
}

// segmentHistorySQL: SegmentHistory's rows (user, map, segment).
const segmentHistorySQL = `FROM segment_efforts WHERE user_id = ? AND map = ? AND segment = ? AND cat = 'trainer'`

// SegmentHistory is a rider's own times on one segment on a trainer or power meter (the boards'
// trainer category): their fastest, their latest, and how many (none: n 0).
func (s *Store) SegmentHistory(ctx context.Context, userID, mapName, segment string) (best, last SegmentTime, n int, err error) {
	const mine = segmentHistorySQL
	if err = s.db.QueryRowContext(ctx, `SELECT COUNT(*) `+mine, userID, mapName, segment).Scan(&n); err != nil || n == 0 {
		return
	}
	if err = s.db.QueryRowContext(ctx, `SELECT ms, avg_w, at `+mine+` ORDER BY ms, at LIMIT 1`, userID, mapName, segment).Scan(&best.Ms, &best.AvgW, &best.At); err != nil {
		return
	}
	err = s.db.QueryRowContext(ctx, `SELECT ms, avg_w, at `+mine+` ORDER BY at DESC LIMIT 1`, userID, mapName, segment).Scan(&last.Ms, &last.AvgW, &last.At)
	return
}

// leadersSQL: SegmentLeaders' query (map, since), on the segment_efforts_recent index.
const leadersSQL = `
		SELECT segment, user_id FROM (
			SELECT segment, user_id, ROW_NUMBER() OVER (PARTITION BY segment ORDER BY ms, at, id) AS n
			FROM segment_efforts WHERE map = ? AND cat = 'trainer' AND at >= ?
		) WHERE n = 1`

// SegmentLeaders: each of a route's segments' fastest rider on a trainer or power meter (the
// boards' trainer category) since `since` (Unix ms): segment id → account id (the earlier of equal
// times).
func (s *Store) SegmentLeaders(ctx context.Context, mapName string, since int64) (map[string]string, error) {
	rows, err := s.db.QueryContext(ctx, leadersSQL, mapName, since)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := map[string]string{}
	for rows.Next() {
		var segment, user string
		if err := rows.Scan(&segment, &user); err != nil {
			return nil, err
		}
		out[segment] = user
	}
	return out, rows.Err()
}

// MyEffort is one of a rider's own segment efforts (Segment Lab: their history).
type MyEffort struct {
	Segment  string   `json:"segment"`
	Cat      string   `json:"cat"`
	Ms       float64  `json:"ms"`
	At       int64    `json:"at"`
	AvgW     *float64 `json:"avgW,omitempty"`
	DraftPct *float64 `json:"draftPct,omitempty"`
}

// MyEfforts are the rider's efforts on a route's segments, newest first (the last `limit`).
func (s *Store) MyEfforts(ctx context.Context, userID, mapName string, limit int) ([]MyEffort, error) {
	rows, err := s.db.QueryContext(ctx, `SELECT segment, cat, ms, at, avg_w, draft_pct FROM segment_efforts WHERE user_id = ? AND map = ? ORDER BY at DESC, id DESC LIMIT ?`, userID, mapName, limit)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := []MyEffort{}
	for rows.Next() {
		var e MyEffort
		if err := rows.Scan(&e.Segment, &e.Cat, &e.Ms, &e.At, &e.AvgW, &e.DraftPct); err != nil {
			return nil, err
		}
		out = append(out, e)
	}
	return out, rows.Err()
}

// boardSQL: SegmentBoard's query (map, segment, cat, since, solo, SoloDraftPct). All time reads the
// segment's own index: `+at` keeps SQLite off segment_efforts_recent, which holds every segment.
func boardSQL(since int64) string {
	at := "at >= ?"
	if since == 0 {
		at = "+at >= ?"
	}
	return `
		WITH best AS (
			SELECT user_id, ms, at, ROW_NUMBER() OVER (PARTITION BY user_id ORDER BY ms, at) AS n
			FROM segment_efforts WHERE map = ? AND segment = ? AND cat = ? AND ` + at + ` AND (? = 0 OR draft_pct < ?)
		)
		SELECT b.user_id, u.name, b.ms, b.at, RANK() OVER (ORDER BY b.ms) AS rank
		FROM best b JOIN users u ON u.id = b.user_id WHERE b.n = 1
		ORDER BY b.ms, b.at`
}

// SegmentBoard is a segment's board in a category since `since` (Unix ms; 0: all time): each
// rider's best (the earlier of equal times), fastest first, the first `limit`, and userID's own
// row when they have one ("" for nobody). solo: efforts ridden in a draft under SoloDraftPct only.
func (s *Store) SegmentBoard(ctx context.Context, mapName, segment, cat string, since int64, limit int, userID string, solo bool) (Board, error) {
	rows, err := s.db.QueryContext(ctx, boardSQL(since), mapName, segment, cat, since, solo, SoloDraftPct)
	if err != nil {
		return Board{}, err
	}
	defer rows.Close()
	board := Board{Rows: []BoardRow{}}
	for rows.Next() {
		var id string
		var row BoardRow
		if err := rows.Scan(&id, &row.Name, &row.Ms, &row.At, &row.Rank); err != nil {
			return Board{}, err
		}
		row.You = userID != "" && id == userID
		board.Riders++
		if row.You {
			you := row
			board.You = &you
		}
		if len(board.Rows) < limit {
			board.Rows = append(board.Rows, row)
		}
	}
	if err := rows.Err(); err != nil && !errors.Is(err, sql.ErrNoRows) {
		return Board{}, err
	}
	return board, nil
}
