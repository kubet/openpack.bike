package store

import (
	"context"
	"database/sql"
	"errors"
	"strconv"
	"time"
)

// ErrSelf: a rider cannot befriend themselves. ErrLimit: the plan's friend limit is reached.
var (
	ErrSelf  = errors.New("self")
	ErrLimit = errors.New("limit")
)

// Friend is another rider as a friend list shows them.
type Friend struct {
	ID         string `json:"id"`
	Name       string `json:"name"`
	FriendCode string `json:"friendCode"`
	Since      int64  `json:"since"`
}

type FriendList struct {
	Friends  []Friend `json:"friends"`
	Incoming []Friend `json:"incoming"` // asked to be your friend
	Outgoing []Friend `json:"outgoing"` // you asked, not answered yet
}

// RequestFriend asks other to be userID's friend. When other already asked userID, the two become
// friends at once. It returns whether they are now friends. limit > 0 caps friends plus open requests.
func (s *Store) RequestFriend(ctx context.Context, userID, other string, limit int) (bool, error) {
	if userID == other {
		return false, ErrSelf
	}
	accepted := false
	err := s.tx(ctx, func(tx *sql.Tx) error {
		var state string
		err := tx.QueryRowContext(ctx, `SELECT state FROM friendships WHERE user_id = ? AND friend_id = ?`, userID, other).Scan(&state)
		if err == nil {
			accepted = state == "accepted"
			return nil // already asked, or already friends
		}
		if !errors.Is(err, sql.ErrNoRows) {
			return err
		}
		if limit > 0 {
			var n int
			if err := tx.QueryRowContext(ctx, `SELECT COUNT(*) FROM friendships WHERE user_id = ?`, userID).Scan(&n); err != nil {
				return err
			}
			if n >= limit {
				return ErrLimit
			}
		}
		now := time.Now().UnixMilli()
		// Asking someone one declined: the decline is over.
		if _, err := tx.ExecContext(ctx, `DELETE FROM friend_declines WHERE user_id = ? AND from_id = ?`, userID, other); err != nil {
			return err
		}
		var theirs string
		err = tx.QueryRowContext(ctx, `SELECT state FROM friendships WHERE user_id = ? AND friend_id = ?`, other, userID).Scan(&theirs)
		if err == nil {
			accepted = true
			if _, err := tx.ExecContext(ctx, `UPDATE friendships SET state = 'accepted' WHERE user_id = ? AND friend_id = ?`, other, userID); err != nil {
				return err
			}
			_, err = tx.ExecContext(ctx, `INSERT INTO friendships (user_id, friend_id, state, created_at) VALUES (?, ?, 'accepted', ?)`, userID, other, now)
			return err
		}
		if !errors.Is(err, sql.ErrNoRows) {
			return err
		}
		_, err = tx.ExecContext(ctx, `INSERT INTO friendships (user_id, friend_id, state, created_at) VALUES (?, ?, 'pending', ?)`, userID, other, now)
		return err
	})
	return accepted, err
}

// AcceptFriend accepts requester's open request to userID.
func (s *Store) AcceptFriend(ctx context.Context, userID, requester string, limit int) error {
	var state string
	err := s.db.QueryRowContext(ctx, `SELECT state FROM friendships WHERE user_id = ? AND friend_id = ?`, requester, userID).Scan(&state)
	if errors.Is(err, sql.ErrNoRows) {
		return ErrNotFound
	}
	if err != nil {
		return err
	}
	_, err = s.RequestFriend(ctx, userID, requester, limit)
	return err
}

// RemoveFriend ends a friendship, or withdraws or declines a request, in both directions. A
// declined request is remembered (DeclineDays): the sender's next ones don't reach this rider.
func (s *Store) RemoveFriend(ctx context.Context, userID, other string) error {
	return s.tx(ctx, func(tx *sql.Tx) error {
		var state string
		incoming := tx.QueryRowContext(ctx, `SELECT state FROM friendships WHERE user_id = ? AND friend_id = ?`, other, userID).Scan(&state) == nil && state == "pending"
		res, err := tx.ExecContext(ctx, `DELETE FROM friendships WHERE (user_id = ? AND friend_id = ?) OR (user_id = ? AND friend_id = ?)`, userID, other, other, userID)
		if err != nil {
			return err
		}
		if n, _ := res.RowsAffected(); n == 0 {
			return ErrNotFound
		}
		if incoming {
			_, err = tx.ExecContext(ctx, `INSERT INTO friend_declines (user_id, from_id, at) VALUES (?, ?, ?) ON CONFLICT(user_id, from_id) DO UPDATE SET at = excluded.at`, userID, other, time.Now().UnixMilli())
		}
		return err
	})
}

// AreFriends: whether userID and other are friends (a request accepted).
func (s *Store) AreFriends(ctx context.Context, userID, other string) (bool, error) {
	var n int
	err := s.db.QueryRowContext(ctx, `SELECT COUNT(*) FROM friendships WHERE user_id = ? AND friend_id = ? AND state = 'accepted'`, userID, other).Scan(&n)
	return n > 0, err
}

// DeclineDays: how long a declined sender's requests stay unseen by the rider who declined.
const DeclineDays = 30

func (s *Store) Friends(ctx context.Context, userID string) (FriendList, error) {
	list := FriendList{Friends: []Friend{}, Incoming: []Friend{}, Outgoing: []Friend{}}
	query := func(q string, into *[]Friend) error {
		rows, err := s.db.QueryContext(ctx, q, userID)
		if err != nil {
			return err
		}
		defer rows.Close()
		for rows.Next() {
			var f Friend
			if err := rows.Scan(&f.ID, &f.Name, &f.FriendCode, &f.Since); err != nil {
				return err
			}
			*into = append(*into, f)
		}
		return rows.Err()
	}
	if err := query(`SELECT u.id, u.name, u.friend_code, f.created_at FROM friendships f JOIN users u ON u.id = f.friend_id
		WHERE f.user_id = ? AND f.state = 'accepted' ORDER BY u.name COLLATE NOCASE`, &list.Friends); err != nil {
		return list, err
	}
	// Incoming: not from someone this rider declined in the last DeclineDays (it waits unseen).
	if err := query(`SELECT u.id, u.name, u.friend_code, f.created_at FROM friendships f JOIN users u ON u.id = f.user_id
		WHERE f.friend_id = ?1 AND f.state = 'pending' AND NOT EXISTS (SELECT 1 FROM friend_declines d WHERE d.user_id = ?1 AND d.from_id = f.user_id AND d.at > `+strconv.FormatInt(time.Now().Add(-DeclineDays*24*time.Hour).UnixMilli(), 10)+`)
		ORDER BY f.created_at DESC`, &list.Incoming); err != nil {
		return list, err
	}
	err := query(`SELECT u.id, u.name, u.friend_code, f.created_at FROM friendships f JOIN users u ON u.id = f.friend_id
		WHERE f.user_id = ? AND f.state = 'pending' ORDER BY f.created_at DESC`, &list.Outgoing)
	return list, err
}
