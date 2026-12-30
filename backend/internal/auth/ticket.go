package auth

import (
	"crypto/hmac"
	"encoding/base64"
	"encoding/json"
	"strings"
	"time"
)

// RideTicket is what a rooms runner needs to know of a rider from the database, signed so a runner
// with the secret and no database can trust it: the account (none for a guest) and its name, its
// weight for races, the scheduled ride the private room it is for belongs to, and the friend asked
// to start next to (Near: only a friend's account). Short-lived: issued as the rider joins
// (TicketTTL).
type RideTicket struct {
	UserID string       `json:"u,omitempty"`
	Name   string       `json:"n,omitempty"`
	RaceKg float64      `json:"k,omitempty"`
	Map    string       `json:"m"`
	Room   string       `json:"r,omitempty"`
	Event  *TicketEvent `json:"e,omitempty"`
	Near   string       `json:"f,omitempty"`
	Exp    int64        `json:"x"`
}

// TicketEvent: the scheduled ride a ticket's room is (store.Event, game.RoomEvent).
type TicketEvent struct {
	StartAt  int64   `json:"s"`
	Kind     string  `json:"k"`
	Distance float64 `json:"d,omitempty"`
	Together bool    `json:"t,omitempty"`
	// Bots: the pack races too (a quick race's room); TT: its race is a time trial.
	Bots bool `json:"b,omitempty"`
	TT   bool `json:"tt,omitempty"`
}

// TicketTTL: how long a ride ticket is good for (one join).
const TicketTTL = 2 * time.Minute

// Ticket signs t: "t1.<JSON, base64url>.<signature>".
func (k Keyed) Ticket(t RideTicket) string {
	body, _ := json.Marshal(t)
	b := base64.RawURLEncoding.EncodeToString(body)
	return "t1." + b + "." + base64.RawURLEncoding.EncodeToString(k.mac("ticket", b))
}

// ParseTicket returns a genuine, unexpired ticket's contents.
func (k Keyed) ParseTicket(token string, now time.Time) (RideTicket, error) {
	p := strings.Split(token, ".")
	if len(p) != 3 || p[0] != "t1" {
		return RideTicket{}, ErrBadToken
	}
	sig, err := base64.RawURLEncoding.DecodeString(p[2])
	if err != nil || !hmac.Equal(sig, k.mac("ticket", p[1])) {
		return RideTicket{}, ErrBadToken
	}
	body, err := base64.RawURLEncoding.DecodeString(p[1])
	var t RideTicket
	if err != nil || json.Unmarshal(body, &t) != nil || t.Exp <= now.UnixMilli() {
		return RideTicket{}, ErrBadToken
	}
	return t, nil
}
