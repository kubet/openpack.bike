package api

import (
	"crypto/subtle"
	"log/slog"
	"net/http"
	"regexp"

	"openpack/backend/internal/auth"
	"openpack/backend/internal/game"
	"openpack/backend/internal/progress"
	"openpack/backend/internal/store"
)

// Rooms is where riders ride: this process's rooms, or the runners' (game.Directory).
type Rooms interface {
	Lobbies() []game.Lobby
	Riding(userIDs []string) map[string]game.Where
	// People: everyone riding, private rooms too.
	People() int
}

var (
	ticketRoom = regexp.MustCompile(`^[a-z0-9]{6,16}$`)
	ticketNear = regexp.MustCompile(`^[A-Za-z0-9_]{1,64}$`)
)

// rideTicket: GET /api/v1/rooms/ticket?map=…&room=…&near=… — what a rooms runner needs to know of
// the asking rider (auth.RideTicket): who they are with a session (and their weight for races), the
// scheduled ride the private room is, if it is one, and `near` when it is a friend of theirs (a
// stranger's account isn't one to be started next to). The game server asks for it as it bridges a
// rider to a runner.
func (s *Server) rideTicket(w http.ResponseWriter, r *http.Request) {
	q := r.URL.Query()
	mapName, room, near := q.Get("map"), q.Get("room"), q.Get("near")
	if !eventMap.MatchString(mapName) || (room != "" && !ticketRoom.MatchString(room)) || (near != "" && !ticketNear.MatchString(near)) {
		writeError(w, http.StatusBadRequest, "bad_request", "A ticket is for a route (and a private room's code).")
		return
	}
	now := s.now()
	t := auth.RideTicket{Map: mapName, Room: room, Exp: now.Add(auth.TicketTTL).UnixMilli()}
	if id := s.viewer(r); id != "" {
		u, err := s.opt.Store.UserByID(r.Context(), id)
		if err != nil {
			s.fail(w, r, err)
			return
		}
		t.UserID, t.Name = u.ID, u.Name
		// A friend check that fails leaves the start next to them out, not the ticket (the rider's
		// account and race weight still go with it).
		if near != "" {
			if ok, err := s.opt.Store.AreFriends(r.Context(), u.ID, near); err != nil {
				slog.Warn("ride ticket: friend check failed", "error", err)
			} else if ok {
				t.Near = near
			}
		}
		if log, err := s.opt.Store.WeightLog(r.Context(), u.ID, now); err == nil {
			if kg, ok := store.RaceWeight(log, now); ok {
				t.RaceKg = kg
			}
		}
	}
	if room != "" {
		if e := s.quick.event(room, mapName); e != nil {
			t.Event = e
		} else if e, err := s.opt.Store.EventByRoom(r.Context(), room); err == nil && e.Map == mapName {
			t.Event = &auth.TicketEvent{StartAt: e.StartAt, Kind: e.Kind, Distance: e.Distance, Together: e.Together}
		}
	}
	writeJSON(w, http.StatusOK, map[string]string{"ticket": s.opt.Keyed.Ticket(t)})
}

// fromRunner: a request made with the runners' key (none set: nobody).
func (s *Server) fromRunner(r *http.Request) bool {
	key := r.Header.Get(game.RunnerKeyHeader)
	return s.opt.RunnerKey != "" && subtle.ConstantTimeCompare([]byte(key), []byte(s.opt.RunnerKey)) == 1
}

// runnerRoute: POST /internal/v1/routes — a runner's catalog route ridden whole by a signed-in
// rider (game/routes.go), for their badges.
func (s *Server) runnerRoute(w http.ResponseWriter, r *http.Request) {
	if !s.fromRunner(r) {
		writeError(w, http.StatusForbidden, "forbidden", "Runners only.")
		return
	}
	var d game.RouteDone
	if !readJSON(w, r, &d) {
		return
	}
	if d.UserID != "" && d.Map != "" {
		if _, err := s.opt.Store.AddRouteBadge(r.Context(), d.UserID, d.Map, d.At, progress.RouteXP(d.LengthM, d.ClimbM)); err != nil {
			s.fail(w, r, err)
			return
		}
	}
	w.WriteHeader(http.StatusNoContent)
}

// runnerLeaders: GET /internal/v1/leaders?map= — a route's segment leaders on the day's boards
// (segment id → account id), for the jerseys a runner's rooms show (game/jerseys.go).
func (s *Server) runnerLeaders(w http.ResponseWriter, r *http.Request) {
	if !s.fromRunner(r) {
		writeError(w, http.StatusForbidden, "forbidden", "Runners only.")
		return
	}
	mapName := r.URL.Query().Get("map")
	if mapName == "" || len(mapName) > 200 {
		writeError(w, http.StatusBadRequest, "bad_request", "Which route?")
		return
	}
	leaders, err := s.opt.Store.SegmentLeaders(r.Context(), mapName, s.now().Add(-store.JerseyWindow).UnixMilli())
	if err != nil {
		s.fail(w, r, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"leaders": leaders})
}

// runnerEffort: POST /internal/v1/efforts — a runner's official segment time for a signed-in rider
// (game.SegmentEffort), kept for the boards when it counts.
func (s *Server) runnerEffort(w http.ResponseWriter, r *http.Request) {
	if !s.fromRunner(r) {
		writeError(w, http.StatusForbidden, "forbidden", "Runners only.")
		return
	}
	var e game.SegmentEffort
	if !readJSON(w, r, &e) {
		return
	}
	cat, counts := e.Board()
	if counts && e.UserID != "" {
		if err := s.opt.Store.AddSegmentEffort(r.Context(), e.UserID, e.Map, e.Segment, cat, e.Ms, e.At, e.AvgW, e.DraftPct); err != nil {
			s.fail(w, r, err)
			return
		}
	}
	w.WriteHeader(http.StatusNoContent)
}
