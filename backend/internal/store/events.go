package store

import (
	"context"
	"crypto/rand"
	"database/sql"
	"errors"
)

// Event is a scheduled ride: a race (over Distance m) or a group ride (Together: kept together) on
// a route at StartAt (Unix ms), in its own private room (Room: the code). Riders: how many are in;
// In: whether the asking rider is.
type Event struct {
	ID          string  `json:"id"`
	Map         string  `json:"map"`
	Kind        string  `json:"kind"`
	Distance    float64 `json:"distance,omitempty"`
	Together    bool    `json:"together,omitempty"`
	StartAt     int64   `json:"startAt"`
	Room        string  `json:"room"`
	CreatorID   string  `json:"-"`
	CreatorName string  `json:"by"`
	Riders      int     `json:"riders"`
	In          bool    `json:"in,omitempty"`
}

// newRoomCode is an event's private room code, as the client's own (protocol.ts newRoomCode).
func newRoomCode() string {
	const alphabet = "abcdefghijkmnpqrstuvwxyz23456789"
	b := make([]byte, 10)
	rand.Read(b)
	for i := range b {
		b[i] = alphabet[int(b[i])%len(alphabet)]
	}
	// Never one that reads as a group ride's (a guest would be turned away).
	if b[0] == 'g' && b[1] == 'r' && b[2] == 'p' {
		return newRoomCode()
	}
	return string(b)
}

// CreateEvent keeps a new event, its creator in it.
// ErrTooMany: the rider has as many events scheduled (or made today) as they may.
var ErrTooMany = errors.New("too many")

// CreateEvent schedules an event, the creator in it, unless they already have `upcoming` events to
// come or made `perDay` in the last day (counted in the same transaction as the insert, so requests
// at once can't each pass the count).
func (s *Store) CreateEvent(ctx context.Context, e Event, now int64, upcoming, perDay int) (Event, error) {
	e.ID, e.Room = NewID(), newRoomCode()
	err := s.tx(ctx, func(tx *sql.Tx) error {
		var ahead, today int
		if err := tx.QueryRowContext(ctx, `SELECT COUNT(CASE WHEN start_at >= ? THEN 1 END), COUNT(CASE WHEN created_at >= ? THEN 1 END) FROM events WHERE creator = ?`,
			now, now-24*60*60*1000, e.CreatorID).Scan(&ahead, &today); err != nil {
			return err
		}
		if ahead >= upcoming || today >= perDay {
			return ErrTooMany
		}
		if _, err := tx.ExecContext(ctx, `INSERT INTO events (id, creator, map, kind, distance, together, start_at, room, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
			e.ID, e.CreatorID, e.Map, e.Kind, e.Distance, e.Together, e.StartAt, e.Room, now); err != nil {
			return err
		}
		_, err := tx.ExecContext(ctx, `INSERT INTO event_riders (event_id, user_id, at) VALUES (?, ?, ?)`, e.ID, e.CreatorID, now)
		return err
	})
	if err != nil {
		return Event{}, err
	}
	return s.Event(ctx, e.ID, e.CreatorID)
}

const eventColumns = `e.id, e.map, e.kind, e.distance, e.together, e.start_at, e.room, e.creator, u.name,
	(SELECT COUNT(*) FROM event_riders r WHERE r.event_id = e.id),
	EXISTS (SELECT 1 FROM event_riders r WHERE r.event_id = e.id AND r.user_id = ?)`

func scanEvent(row interface{ Scan(...any) error }) (Event, error) {
	var e Event
	err := row.Scan(&e.ID, &e.Map, &e.Kind, &e.Distance, &e.Together, &e.StartAt, &e.Room, &e.CreatorID, &e.CreatorName, &e.Riders, &e.In)
	return e, err
}

// Event is one event as `userID` sees it ("" for nobody); ErrNotFound when there is none.
func (s *Store) Event(ctx context.Context, id, userID string) (Event, error) {
	e, err := scanEvent(s.db.QueryRowContext(ctx, `SELECT `+eventColumns+` FROM events e JOIN users u ON u.id = e.creator WHERE e.id = ?`, userID, id))
	if errors.Is(err, sql.ErrNoRows) {
		return Event{}, ErrNotFound
	}
	return e, err
}

// EventByRoom is the event a private room belongs to, if any.
func (s *Store) EventByRoom(ctx context.Context, room string) (Event, error) {
	e, err := scanEvent(s.db.QueryRowContext(ctx, `SELECT `+eventColumns+` FROM events e JOIN users u ON u.id = e.creator WHERE e.room = ?`, "", room))
	if errors.Is(err, sql.ErrNoRows) {
		return Event{}, ErrNotFound
	}
	return e, err
}

// Events lists the events of a kind ("" for both) starting between from and to (Unix ms), soonest
// first, the first `limit`.
func (s *Store) Events(ctx context.Context, kind string, from, to int64, limit int, userID string) ([]Event, error) {
	rows, err := s.db.QueryContext(ctx, `SELECT `+eventColumns+` FROM events e JOIN users u ON u.id = e.creator
		WHERE e.start_at >= ? AND e.start_at < ? AND (? = '' OR e.kind = ?) ORDER BY e.start_at, e.id LIMIT ?`, userID, from, to, kind, kind, limit)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := []Event{}
	for rows.Next() {
		e, err := scanEvent(rows)
		if err != nil {
			return nil, err
		}
		out = append(out, e)
	}
	return out, rows.Err()
}

// UpcomingEventsBy counts a creator's events starting after `from`.
func (s *Store) UpcomingEventsBy(ctx context.Context, creator string, from int64) (n int, err error) {
	err = s.db.QueryRowContext(ctx, `SELECT COUNT(*) FROM events WHERE creator = ? AND start_at >= ?`, creator, from).Scan(&n)
	return
}

// SetEventRider puts a rider in an event or takes them out.
func (s *Store) SetEventRider(ctx context.Context, eventID, userID string, in bool, now int64) error {
	var err error
	if in {
		_, err = s.db.ExecContext(ctx, `INSERT INTO event_riders (event_id, user_id, at) VALUES (?, ?, ?) ON CONFLICT DO NOTHING`, eventID, userID, now)
	} else {
		_, err = s.db.ExecContext(ctx, `DELETE FROM event_riders WHERE event_id = ? AND user_id = ?`, eventID, userID)
	}
	return err
}

// DeleteEvent cancels an event (its creator's to do).
func (s *Store) DeleteEvent(ctx context.Context, id, creator string) error {
	res, err := s.db.ExecContext(ctx, `DELETE FROM events WHERE id = ? AND creator = ?`, id, creator)
	if err != nil {
		return err
	}
	if n, _ := res.RowsAffected(); n == 0 {
		return ErrNotFound
	}
	return nil
}
