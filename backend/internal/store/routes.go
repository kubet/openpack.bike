package store

import "context"

// RouteBadge: a catalog route the rider rode whole (game/routes.go), first when, and its XP.
type RouteBadge struct {
	Map string `json:"map"`
	At  int64  `json:"at"`
	XP  int64  `json:"xp"`
}

// AddRouteBadge keeps a route ridden whole, the first time only: true when it is new.
func (s *Store) AddRouteBadge(ctx context.Context, userID, mapName string, at, xp int64) (bool, error) {
	res, err := s.db.ExecContext(ctx, `INSERT OR IGNORE INTO route_badges (user_id, map, at, xp) VALUES (?, ?, ?, ?)`, userID, mapName, at, xp)
	if err != nil {
		return false, err
	}
	n, err := res.RowsAffected()
	return n > 0, err
}

// RouteBadges: the rider's routes ridden whole, first first.
func (s *Store) RouteBadges(ctx context.Context, userID string) ([]RouteBadge, error) {
	rows, err := s.db.QueryContext(ctx, `SELECT map, at, xp FROM route_badges WHERE user_id = ? ORDER BY at, map`, userID)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := []RouteBadge{}
	for rows.Next() {
		var b RouteBadge
		if err := rows.Scan(&b.Map, &b.At, &b.XP); err != nil {
			return nil, err
		}
		out = append(out, b)
	}
	return out, rows.Err()
}
