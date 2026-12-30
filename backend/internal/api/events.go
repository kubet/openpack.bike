package api

import (
	"errors"
	"net/http"
	"regexp"
	"strings"
	"time"

	"openpack/backend/internal/auth"
	"openpack/backend/internal/store"
)

// Scheduled rides (store.Event): anyone sees the upcoming ones; a signed-in rider schedules one
// (a few at a time), says they're in, or cancels their own. The ride itself is the event's private
// room, which starts its race on time (game.RoomEvent).
const (
	eventSoonest    = 5 * time.Minute     // an event starts at least this far ahead
	eventFurthest   = 30 * 24 * time.Hour // and at most this far
	eventListAhead  = 14 * 24 * time.Hour // the list looks this far ahead
	eventListBehind = 30 * time.Minute    // and keeps one this long after its start (riding now)
	eventsPerRider  = 5                   // upcoming events a rider may have scheduled
	eventsPerDay    = 10                  // events a rider may make in a day
	eventOpenAfter  = 30 * time.Minute    // a ride can be joined this long after its start (client EVENT_OPEN_AFTER_MS)
	raceMinM        = 500.0               // as the rooms' races (protocol.ts RACE_MIN_M, RACE_MAX_M)
	raceMaxM        = 100_000.0
)

var eventMap = regexp.MustCompile(`^[a-zA-Z0-9_-]{1,120}$`)

// viewer is the signed-in rider asking, if any ("").
func (s *Server) viewer(r *http.Request) string {
	if c, err := r.Cookie(sessionCookie); err == nil && c.Value != "" {
		if u, err := s.opt.Store.SessionUser(r.Context(), auth.HashToken(c.Value), sessionTTL); err == nil {
			return u.ID
		}
	}
	return ""
}

// listEvents: GET /api/v1/events?kind=race|group — the next ones (and those started within the
// last half hour, ridden now), soonest first.
func (s *Server) listEvents(w http.ResponseWriter, r *http.Request) {
	kind := r.URL.Query().Get("kind")
	if kind != "" && kind != "race" && kind != "group" {
		writeError(w, http.StatusBadRequest, "bad_request", "kind is race or group.")
		return
	}
	now := s.now()
	events, err := s.opt.Store.Events(r.Context(), kind, now.Add(-eventListBehind).UnixMilli(), now.Add(eventListAhead).UnixMilli(), 8, s.viewer(r))
	if err != nil {
		s.fail(w, r, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"events": events})
}

// getEvent: GET /api/v1/events/{id}.
func (s *Server) getEvent(w http.ResponseWriter, r *http.Request) {
	e, err := s.opt.Store.Event(r.Context(), r.PathValue("id"), s.viewer(r))
	if errors.Is(err, store.ErrNotFound) {
		writeError(w, http.StatusNotFound, "not_found", "There's no such ride: it may have been cancelled.")
		return
	}
	if err != nil {
		s.fail(w, r, err)
		return
	}
	writeJSON(w, http.StatusOK, e)
}

// createEvent: POST /api/v1/events {map, kind, distance?, together?, startAt}.
func (s *Server) createEvent(w http.ResponseWriter, r *http.Request, u store.User) {
	var in struct {
		Map      string  `json:"map"`
		Kind     string  `json:"kind"`
		Distance float64 `json:"distance"`
		Together bool    `json:"together"`
		StartAt  int64   `json:"startAt"`
	}
	if !readJSON(w, r, &in) {
		return
	}
	now := s.now()
	switch {
	case !eventMap.MatchString(in.Map):
		writeError(w, http.StatusBadRequest, "bad_request", "Choose a route.")
		return
	case strings.HasPrefix(in.Map, "route_"):
		// A rider's own route is theirs to ride (and those they invite): not for a public event.
		writeError(w, http.StatusBadRequest, "own_route", "Scheduled rides are on the built-in routes: your own route is for you and the friends you invite.")
		return
	case in.Kind != "race" && in.Kind != "group":
		writeError(w, http.StatusBadRequest, "bad_request", "A scheduled ride is a race or a group ride.")
		return
	case !offers(in.Map, in.Kind):
		writeError(w, http.StatusBadRequest, "bad_route", "Pick a route from the "+map[string]string{"race": "race", "group": "group ride"}[in.Kind]+" list.")
		return
	case in.Kind == "race" && !(in.Distance >= raceMinM && in.Distance <= raceMaxM):
		writeError(w, http.StatusBadRequest, "bad_request", "A race is 0.5 to 100 km.")
		return
	case in.StartAt < now.Add(eventSoonest).UnixMilli() || in.StartAt > now.Add(eventFurthest).UnixMilli():
		writeError(w, http.StatusBadRequest, "bad_start", "Pick a start at least 5 minutes from now, within 30 days.")
		return
	}
	if in.Kind == "group" {
		in.Distance = 0
	} else {
		in.Together = false
	}
	e, err := s.opt.Store.CreateEvent(r.Context(), store.Event{Map: in.Map, Kind: in.Kind, Distance: in.Distance, Together: in.Together, StartAt: in.StartAt, CreatorID: u.ID}, now.UnixMilli(), eventsPerRider, eventsPerDay)
	if errors.Is(err, store.ErrTooMany) {
		writeError(w, http.StatusConflict, "too_many", "You have 5 rides scheduled, or made 10 today: cancel one, or let one start first.")
		return
	}
	if err != nil {
		s.fail(w, r, err)
		return
	}
	writeJSON(w, http.StatusCreated, e)
}

// setEventRider: PUT (in) or DELETE (out) /api/v1/events/{id}/riders/me.
func (s *Server) setEventRider(in bool) handler {
	return func(w http.ResponseWriter, r *http.Request, u store.User) {
		id := r.PathValue("id")
		ev, err := s.opt.Store.Event(r.Context(), id, "")
		if errors.Is(err, store.ErrNotFound) {
			writeError(w, http.StatusNotFound, "not_found", "There's no such ride: it may have been cancelled.")
			return
		} else if err != nil {
			s.fail(w, r, err)
			return
		}
		// In once it's over (its room closed half an hour after the start): nothing to be in.
		if in && s.now().UnixMilli() > ev.StartAt+eventOpenAfter.Milliseconds() {
			writeError(w, http.StatusConflict, "over", "That ride is over.")
			return
		}
		if err := s.opt.Store.SetEventRider(r.Context(), id, u.ID, in, s.now().UnixMilli()); err != nil {
			s.fail(w, r, err)
			return
		}
		e, err := s.opt.Store.Event(r.Context(), id, u.ID)
		if err != nil {
			s.fail(w, r, err)
			return
		}
		writeJSON(w, http.StatusOK, e)
	}
}

// deleteEvent: DELETE /api/v1/events/{id} — the creator cancels it.
func (s *Server) deleteEvent(w http.ResponseWriter, r *http.Request, u store.User) {
	if err := s.opt.Store.DeleteEvent(r.Context(), r.PathValue("id"), u.ID); errors.Is(err, store.ErrNotFound) {
		writeError(w, http.StatusNotFound, "not_found", "Only the rider who scheduled a ride can cancel it.")
		return
	} else if err != nil {
		s.fail(w, r, err)
		return
	}
	w.WriteHeader(http.StatusNoContent)
}
