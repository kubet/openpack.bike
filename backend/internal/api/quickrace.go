package api

import (
	"crypto/rand"
	"math"
	"net/http"
	"openpack/backend/internal/store"
	"strconv"
	"strings"
	"sync"
	"time"

	"openpack/backend/internal/auth"
)

// Quick races: Race on the home page puts the rider in a room of the race's own (a private room,
// only its racers in it), not the route's open road. Riders who pick the same route and length
// within quickLead land in the same one; its race is called as the first arrives, starts at
// startAt, and the pack races too. Guests and free riders alike: no sign-in. Kept in memory: a
// restart forgets rooms not yet handed out, and rooms already riding hold their race themselves.
const (
	quickLead   = 40 * time.Second // a new race room's race starts this long after it is made
	quickJoinBy = 15 * time.Second // and is handed out while this much is left (time to load in)
	quickKeep   = 30 * time.Minute // a room's race is known this long after its start (tickets)
	// QuickRoomPrefix starts a quick race room's code (protocol.ts ROOM_CODE: a-z0-9, 6 to 16).
	QuickRoomPrefix = "race"
)

type quickRace struct {
	room, mapName string
	distance      float64
	tt            bool
	startAt       int64
}

type quickRaces struct {
	mu     sync.Mutex
	open   map[string]*quickRace // the room handed out for a route and length
	byRoom map[string]*quickRace
}

// take: the race room for this route, length and kind (a time trial or not; made when there's none
// still to join).
func (q *quickRaces) take(mapName string, distance float64, tt bool, now time.Time) *quickRace {
	q.mu.Lock()
	defer q.mu.Unlock()
	if q.open == nil {
		q.open, q.byRoom = map[string]*quickRace{}, map[string]*quickRace{}
	}
	ms := now.UnixMilli()
	for key, r := range q.open {
		if r.startAt < ms {
			delete(q.open, key)
		}
	}
	for room, r := range q.byRoom {
		if ms-r.startAt > quickKeep.Milliseconds() {
			delete(q.byRoom, room)
		}
	}
	key := mapName + "|" + strconv.FormatFloat(distance, 'f', -1, 64) + "|" + strconv.FormatBool(tt)
	if r := q.open[key]; r != nil && r.startAt-ms >= quickJoinBy.Milliseconds() {
		return r
	}
	r := &quickRace{room: QuickRoomPrefix + roomCode(10), mapName: mapName, distance: distance, tt: tt, startAt: ms + quickLead.Milliseconds()}
	q.open[key], q.byRoom[r.room] = r, r
	return r
}

// event: the race a quick race room holds, for its tickets.
func (q *quickRaces) event(room, mapName string) *auth.TicketEvent {
	q.mu.Lock()
	defer q.mu.Unlock()
	if r := q.byRoom[room]; r != nil && r.mapName == mapName {
		return &auth.TicketEvent{StartAt: r.startAt, Kind: "race", Distance: r.distance, Bots: true, TT: r.tt}
	}
	return nil
}

// quickRace: POST /api/v1/races/quick {map, distance, tt} → {room, startAt}. Races are for riders with an
// account (signed in: their room ticket carries it, and the room lets them in the race).
func (s *Server) quickRace(w http.ResponseWriter, r *http.Request, _ store.User) {
	if !s.quickPace.Allow(s.client(r), s.now()) {
		writeError(w, http.StatusTooManyRequests, "rate_limited", "Slow down a little.")
		return
	}
	var in struct {
		Map      string  `json:"map"`
		Distance float64 `json:"distance"`
		TT       bool    `json:"tt"`
	}
	if !readJSON(w, r, &in) {
		return
	}
	switch {
	case !eventMap.MatchString(in.Map) || strings.HasPrefix(in.Map, "route_"):
		// A rider's own route is theirs (and their friends'): its race is in its own room already.
		writeError(w, http.StatusBadRequest, "bad_request", "Quick races are on the built-in routes.")
		return
	case !offers(in.Map, "race"):
		writeError(w, http.StatusBadRequest, "bad_route", "Pick a route from the race list.")
		return
	case !(in.Distance >= raceMinM && in.Distance <= raceMaxM):
		writeError(w, http.StatusBadRequest, "bad_request", "A race is 0.5 to 100 km.")
		return
	}
	q := s.quick.take(in.Map, math.Round(in.Distance), in.TT, s.now())
	writeJSON(w, http.StatusOK, map[string]any{"room": q.room, "startAt": q.startAt})
}

// roomCode: n characters of a room code's alphabet (no 0/o, 1/l).
func roomCode(n int) string {
	const alphabet = "abcdefghijkmnpqrstuvwxyz23456789"
	b := make([]byte, n)
	rand.Read(b)
	for i := range b {
		b[i] = alphabet[int(b[i])%len(alphabet)]
	}
	return string(b)
}
