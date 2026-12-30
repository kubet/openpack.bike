package api

import (
	"net/http"
	"time"

	"openpack/backend/internal/auth"
	"openpack/backend/internal/store"
)

// segmentBoard is a timed segment's board: GET /api/v1/segments/board?map=…&segment=…&cat=trainer|kb
// &period=day|all(&solo=1: efforts ridden mostly out of a draft). Each rider's best (the room's official times: a trainer's verified ones, or the
// keyboard category's), the first ten, over the last 24 hours or all time; with a session, the
// asking rider's own place too. Open to anyone: the names are the riders' own.
func (s *Server) segmentBoard(w http.ResponseWriter, r *http.Request) {
	q := r.URL.Query()
	mapName, segment, cat, period := q.Get("map"), q.Get("segment"), q.Get("cat"), q.Get("period")
	if mapName == "" || segment == "" || len(mapName) > 200 || len(segment) > 200 || (cat != "trainer" && cat != "kb") || (period != "day" && period != "all") {
		writeError(w, http.StatusBadRequest, "bad_request", "A board needs a map, a segment, a category (trainer or kb) and a period (day or all).")
		return
	}
	var since int64
	if period == "day" {
		since = time.Now().Add(-24 * time.Hour).UnixMilli()
	}
	userID := ""
	if c, err := r.Cookie(sessionCookie); err == nil && c.Value != "" {
		if u, err := s.opt.Store.SessionUser(r.Context(), auth.HashToken(c.Value), sessionTTL); err == nil {
			userID = u.ID
		}
	}
	board, err := s.opt.Store.SegmentBoard(r.Context(), mapName, segment, cat, since, 10, userID, q.Get("solo") == "1")
	if err != nil {
		s.fail(w, r, err)
		return
	}
	writeJSON(w, http.StatusOK, board)
}

// myEfforts: GET /api/v1/me/segments?map=… — the rider's own efforts on the route's segments, newest
// first: time, mean power and how much of it was in a draft (Segment Lab).
func (s *Server) myEfforts(w http.ResponseWriter, r *http.Request, u store.User) {
	mapName := r.URL.Query().Get("map")
	if mapName == "" || len(mapName) > 200 {
		writeError(w, http.StatusBadRequest, "bad_request", "Which route?")
		return
	}
	efforts, err := s.opt.Store.MyEfforts(r.Context(), u.ID, mapName, 500)
	if err != nil {
		s.fail(w, r, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"efforts": efforts})
}
