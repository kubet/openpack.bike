// Package api is the backend's HTTP API under /api/v1: accounts, preferences, rides and friends.
// JSON in and out; errors are {"error": {"code", "message"}}.
package api

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"log/slog"
	"mime"
	"net"
	"net/http"
	"strings"
	"sync"
	"time"

	"openpack/backend/internal/auth"
	"openpack/backend/internal/connect"
	"openpack/backend/internal/game"
	"openpack/backend/internal/jev"
	"openpack/backend/internal/mail"
	"openpack/backend/internal/plans"
	"openpack/backend/internal/store"
)

const (
	sessionCookie = "op_session"
	sessionTTL    = 60 * 24 * time.Hour
	guestTTL      = 30 * 24 * time.Hour
	codeTTL       = 10 * time.Minute
	codeAttempts  = 5
	jsonLimit     = 64 << 10
)

type Options struct {
	Store *store.Store
	Keyed auth.Keyed
	// Sends sign-in codes; nil: email codes are off (no SMTP set up), Google signs in.
	Mailer mail.Mailer
	// Dev returns sign-in codes in the response and allows cookies over plain HTTP.
	Dev bool
	// TrustProxy: the game server in front of the API sits on a private network (Docker); from a
	// private address its X-Forwarded-For is the rider's.
	TrustProxy bool
	// Origins allowed to make state-changing browser requests, e.g. "https://openpack.app".
	Origins []string
	// Plans per tier; zero values use package plans.
	Free, Paid plans.Plan
	// The multiplayer rooms, for lobbies and where friends ride (nil: none).
	Rooms Rooms
	// RunnerKey: the key rooms runners and game servers share (OPENPACK_RUNNER_KEY); none: no runner
	// may post to the API.
	RunnerKey string
	// Apps finished rides go to: credentials sealed with Sealer.
	Sealer    connect.Sealer
	Intervals connect.Intervals
	Strava    connect.Strava
	// Sign in with Google (auth.Google.Available: set up); GoogleRedirect is the redirect URI its
	// client lists, empty: <site>/google/redirect.
	Google         auth.Google
	GoogleRedirect string
	// Jev reads Ask your rides' questions (nil: the feature is off).
	Jev *jev.Client
}

type Server struct {
	opt      Options
	origins  map[string]bool
	byClient *auth.Limiter // sign-in attempts per client address
	byEmail  *auth.Limiter // codes sent per email
	guests   *auth.Limiter
	// Quick races' rooms, and how often one address asks for one.
	quick     quickRaces
	quickPace *auth.Limiter
	// How often a rider asks their rides a question.
	askPace *auth.Limiter
	// Each account's language-model calls (Ask, plain-words workouts), an hour's and a day's (ask.go).
	aiCalls aiCalls
	// The live coach: its calls per rider, and each ride's session (coach.go).
	coachPace *auth.Limiter
	coaches   coachSessions
	// Each ride's bound on its rider's W′ recovery rate (analysis.go).
	recovery recoveryCache
	// Wrong sign-in codes per email, and codes sent per email (auth.go).
	codeFails, codesSent codeFailures
	// Friend requests per account (me.go), and intervals.icu keys tried (connections.go: each asks
	// intervals.icu, which limits this server's address for everyone).
	friendPace, intervalsPace *auth.Limiter
	// Ride uploads per account, the streams opened at once (analysis.go), and the accounts with one
	// open (one at a time each).
	uploads   *auth.Limiter
	streams   chan struct{}
	streaming streamingAccounts
	// The other streams open at once: a ride analysed again as it is viewed, and the rides read
	// for the rider's W′ recovery (analysis.go). Each can be tens of MB; the room shares the memory.
	views, reads chan struct{}
	// The rooms' lobbies and people a moment ago (lobbies).
	lobbyMu     sync.Mutex
	lobbyAt     time.Time
	lobbyList   []game.Lobby
	lobbyPeople int
	now         func() time.Time
}

func New(opt Options) *Server {
	if opt.Free.Tier == "" {
		opt.Free = plans.Free
	}
	if opt.Paid.Tier == "" {
		opt.Paid = plans.Paid
	}
	s := &Server{opt: opt, origins: map[string]bool{}, byClient: auth.NewLimiter(20, 10), byEmail: auth.NewLimiter(1, 3), guests: auth.NewLimiter(30, 20), quickPace: auth.NewLimiter(20, 10), askPace: auth.NewLimiter(20, 20), coachPace: auth.NewLimiter(30, 20), uploads: auth.NewLimiter(30, 60), friendPace: auth.NewLimiter(3, 10), intervalsPace: auth.NewLimiter(5, 5), streams: make(chan struct{}, 2), views: make(chan struct{}, 2), reads: make(chan struct{}, 2), now: time.Now}
	for _, o := range opt.Origins {
		s.origins[strings.TrimRight(o, "/")] = true
	}
	return s
}

func (s *Server) plan(u store.User) plans.Plan {
	p := s.opt.Free
	if u.Tier == "paid" {
		p = s.opt.Paid
	}
	// Ask your rides needs Jev (TYPESAFE_API_KEY, not turned off).
	p.Ask = p.Ask && s.opt.Jev != nil
	return p
}

func (s *Server) Handler() http.Handler {
	mux := http.NewServeMux()
	mux.HandleFunc("GET /api/v1/health", s.health)
	mux.HandleFunc("GET /api/v1/plans", s.listPlans)
	mux.HandleFunc("GET /api/v1/lobbies", s.lobbies)
	mux.HandleFunc("GET /api/v1/segments/board", s.segmentBoard)
	mux.HandleFunc("GET /api/v1/rooms/ticket", s.rideTicket)
	mux.HandleFunc("POST /api/v1/races/quick", s.signedIn(s.quickRace))
	mux.HandleFunc("POST /internal/v1/efforts", s.runnerEffort)
	mux.HandleFunc("POST /internal/v1/routes", s.runnerRoute)
	mux.HandleFunc("GET /internal/v1/leaders", s.runnerLeaders)
	mux.HandleFunc("GET /api/v1/events", s.listEvents)
	mux.HandleFunc("GET /api/v1/events/{id}", s.getEvent)
	mux.HandleFunc("POST /api/v1/events", s.signedIn(s.createEvent))
	mux.HandleFunc("DELETE /api/v1/events/{id}", s.signedIn(s.deleteEvent))
	mux.HandleFunc("PUT /api/v1/events/{id}/riders/me", s.signedIn(s.setEventRider(true)))
	mux.HandleFunc("DELETE /api/v1/events/{id}/riders/me", s.signedIn(s.setEventRider(false)))
	mux.HandleFunc("POST /api/v1/auth/guest", s.guest)
	mux.HandleFunc("POST /api/v1/auth/email/start", s.emailStart)
	mux.HandleFunc("POST /api/v1/auth/email/verify", s.emailVerify)
	mux.HandleFunc("POST /api/v1/auth/logout", s.logout)
	mux.HandleFunc("GET /api/v1/auth/google/start", s.googleStart)
	mux.HandleFunc("GET /google/redirect", s.googleCallback)
	mux.HandleFunc("POST /api/v1/auth/google/app", s.googleApp)
	mux.HandleFunc("GET /api/v1/me", s.signedIn(s.me))
	mux.HandleFunc("GET /api/v1/session", s.session)
	mux.HandleFunc("PATCH /api/v1/me", s.signedIn(s.patchMe))
	mux.HandleFunc("DELETE /api/v1/me", s.signedIn(s.deleteMe))
	mux.HandleFunc("GET /api/v1/me/preferences", s.signedIn(s.getPreferences))
	mux.HandleFunc("PUT /api/v1/me/preferences", s.signedIn(s.putPreferences))
	mux.HandleFunc("GET /api/v1/me/rides", s.signedIn(s.listRides))
	mux.HandleFunc("POST /api/v1/me/rides", s.signedIn(s.saveRide))
	mux.HandleFunc("GET /api/v1/me/rides/{id}", s.signedIn(s.getRide))
	mux.HandleFunc("GET /api/v1/me/rides/{id}/fit", s.signedIn(s.getRideFIT))
	mux.HandleFunc("GET /api/v1/me/rides/{id}/analysis", s.signedIn(s.rideAnalysis))
	mux.HandleFunc("GET /api/v1/me/fitness", s.signedIn(s.fitness))
	mux.HandleFunc("GET /api/v1/me/today", s.signedIn(s.today))
	mux.HandleFunc("POST /api/v1/me/ask", s.signedIn(s.ask))
	mux.HandleFunc("POST /api/v1/me/coach", s.signedIn(s.coach))
	mux.HandleFunc("GET /api/v1/me/segments", s.signedIn(s.myEfforts))
	mux.HandleFunc("POST /api/v1/me/workout/words", s.signedIn(s.workoutWords))
	mux.HandleFunc("DELETE /api/v1/me/rides/{id}", s.signedIn(s.deleteRide))
	mux.HandleFunc("GET /api/v1/me/friends", s.signedIn(s.listFriends))
	mux.HandleFunc("POST /api/v1/me/friends", s.signedIn(s.addFriend))
	mux.HandleFunc("POST /api/v1/me/friends/{id}/accept", s.signedIn(s.acceptFriend))
	mux.HandleFunc("DELETE /api/v1/me/friends/{id}", s.signedIn(s.removeFriend))
	mux.HandleFunc("GET /api/v1/me/connections", s.signedIn(s.listConnections))
	mux.HandleFunc("PUT /api/v1/me/connections/intervals", s.signedIn(s.connectIntervals))
	mux.HandleFunc("GET /api/v1/me/connections/intervals/planned", s.signedIn(s.plannedWorkouts))
	mux.HandleFunc("DELETE /api/v1/me/connections/{provider}", s.signedIn(s.disconnect))
	mux.HandleFunc("GET /api/v1/connect/strava/start", s.signedIn(s.stravaStart))
	mux.HandleFunc("GET /api/v1/connect/strava/callback", s.stravaCallback)
	mux.HandleFunc("/api/v1/", func(w http.ResponseWriter, r *http.Request) {
		writeError(w, http.StatusNotFound, "not_found", "No such endpoint.")
	})
	return s.recover(s.sameSite(mux))
}

// sameSite refuses state-changing browser requests from other sites (CSRF). Browsers always send
// Origin on such requests; tools that send none are not browsers and carry no ambient cookie risk.
func (s *Server) sameSite(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Method != http.MethodGet && r.Method != http.MethodHead && r.Method != http.MethodOptions {
			if o := r.Header.Get("Origin"); o != "" && !s.origins[o] {
				writeError(w, http.StatusForbidden, "bad_origin", "Requests from this site are not allowed.")
				return
			}
		}
		w.Header().Set("Cache-Control", "no-store")
		next.ServeHTTP(w, r)
	})
}

func (s *Server) recover(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		defer func() {
			if v := recover(); v != nil {
				slog.Error("panic", "path", r.URL.Path, "error", v)
				writeError(w, http.StatusInternalServerError, "internal", "Something went wrong on our side.")
			}
		}()
		next.ServeHTTP(w, r)
	})
}

type handler func(w http.ResponseWriter, r *http.Request, u store.User)

// signedIn resolves the session cookie to its user, or answers 401.
func (s *Server) signedIn(h handler) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		c, err := r.Cookie(sessionCookie)
		if err != nil || c.Value == "" {
			writeError(w, http.StatusUnauthorized, "signed_out", "Sign in to use this.")
			return
		}
		u, err := s.opt.Store.SessionUser(r.Context(), auth.HashToken(c.Value), sessionTTL)
		if errors.Is(err, store.ErrNotFound) {
			s.clearCookie(w)
			writeError(w, http.StatusUnauthorized, "signed_out", "Your session has ended. Sign in again.")
			return
		}
		if err != nil {
			s.fail(w, r, err)
			return
		}
		h(w, r, u)
	}
}

// session is the account this browser is signed in to, as /me gives it, or none: a guest is not an
// error (the app asks on every start, and a 401 there reads as a failure in every guest's console).
func (s *Server) session(w http.ResponseWriter, r *http.Request) {
	c, err := r.Cookie(sessionCookie)
	// Signed out: the ways in this server offers besides an email code.
	signedOut := map[string]any{"user": nil, "signIn": map[string]bool{"google": s.opt.Google.Available(), "email": s.opt.Mailer != nil}}
	if err != nil || c.Value == "" {
		writeJSON(w, http.StatusOK, signedOut)
		return
	}
	u, err := s.opt.Store.SessionUser(r.Context(), auth.HashToken(c.Value), sessionTTL)
	if errors.Is(err, store.ErrNotFound) {
		s.clearCookie(w)
		writeJSON(w, http.StatusOK, signedOut)
		return
	}
	if err != nil {
		s.fail(w, r, err)
		return
	}
	s.me(w, r, u)
}

func (s *Server) setCookie(w http.ResponseWriter, token string) {
	http.SetCookie(w, &http.Cookie{Name: sessionCookie, Value: token, Path: "/", MaxAge: int(sessionTTL / time.Second), HttpOnly: true, Secure: !s.opt.Dev, SameSite: http.SameSiteLaxMode})
}

func (s *Server) clearCookie(w http.ResponseWriter) {
	http.SetCookie(w, &http.Cookie{Name: sessionCookie, Value: "", Path: "/", MaxAge: -1, HttpOnly: true, Secure: !s.opt.Dev, SameSite: http.SameSiteLaxMode})
}

// client is the rider's address: the X-Forwarded-For our own proxy set, from this machine or (with
// TrustProxy) from the private network the game server reaches us on; else the connection's
// address. A rider can't reach either from outside, so can't name themselves someone else.
func (s *Server) client(r *http.Request) string {
	host, _, err := net.SplitHostPort(r.RemoteAddr)
	if err != nil {
		host = r.RemoteAddr
	}
	if ip := net.ParseIP(host); ip != nil && (ip.IsLoopback() || s.opt.TrustProxy && ip.IsPrivate()) {
		if xff := r.Header.Get("X-Forwarded-For"); xff != "" {
			parts := strings.Split(xff, ",")
			return strings.TrimSpace(parts[len(parts)-1])
		}
	}
	return host
}

// readJSON decodes a JSON body of at most jsonLimit bytes into v, rejecting unknown fields.
func readJSON(w http.ResponseWriter, r *http.Request, v any) bool {
	if mt, _, _ := mime.ParseMediaType(r.Header.Get("Content-Type")); mt != "application/json" {
		writeError(w, http.StatusUnsupportedMediaType, "json_required", "Send JSON (Content-Type: application/json).")
		return false
	}
	dec := json.NewDecoder(http.MaxBytesReader(w, r.Body, jsonLimit))
	dec.DisallowUnknownFields()
	if err := dec.Decode(v); err != nil {
		writeError(w, http.StatusBadRequest, "bad_json", fmt.Sprintf("The request body is not valid: %v.", err))
		return false
	}
	return true
}

func writeJSON(w http.ResponseWriter, status int, v any) {
	w.Header().Set("Content-Type", "application/json; charset=utf-8")
	w.WriteHeader(status)
	json.NewEncoder(w).Encode(v)
}

func writeError(w http.ResponseWriter, status int, code, message string) {
	writeJSON(w, status, map[string]any{"error": map[string]string{"code": code, "message": message}})
}

func (s *Server) fail(w http.ResponseWriter, r *http.Request, err error) {
	slog.Error("request failed", "method", r.Method, "path", r.URL.Path, "error", err)
	writeError(w, http.StatusInternalServerError, "internal", "Something went wrong on our side.")
}

func (s *Server) health(w http.ResponseWriter, r *http.Request) {
	writeJSON(w, http.StatusOK, map[string]any{"ok": true, "time": s.now().UnixMilli()})
}

// lobbies: the open rooms by route (`riding`: the people in them), and `people`, everyone riding
// (in private rooms too: a group ride, a race, their own route), the "on the road now" total.
func (s *Server) lobbies(w http.ResponseWriter, r *http.Request) {
	list, people := s.lobbyCounts()
	riding := 0
	for _, l := range list {
		riding += l.Riders
	}
	writeJSON(w, http.StatusOK, map[string]any{"lobbies": list, "riding": riding, "people": max(people, riding)})
}

// lobbyCounts: the rooms' lobbies and people. Every open home page asks every 3 s, and each ask
// asked every runner twice: the runners are asked at most every 2 s, the answer shared, its time
// taken when it came (taken before, a runner that didn't answer took 2 s, and every ask queued
// behind it asked again: the fourth of four waited 8 s).
func (s *Server) lobbyCounts() ([]game.Lobby, int) {
	s.lobbyMu.Lock()
	defer s.lobbyMu.Unlock()
	if s.lobbyAt.IsZero() || s.now().Sub(s.lobbyAt) >= 2*time.Second {
		s.lobbyList, s.lobbyPeople = []game.Lobby{}, 0
		if s.opt.Rooms != nil {
			s.lobbyList, s.lobbyPeople = s.opt.Rooms.Lobbies(), s.opt.Rooms.People()
		}
		s.lobbyAt = s.now()
	}
	return s.lobbyList, s.lobbyPeople
}

// UseRooms connects the multiplayer rooms (before serving).
func (s *Server) UseRooms(r Rooms) { s.opt.Rooms = r }

// SessionUser resolves a session token (the rooms' way to know a signed-in rider).
func (s *Server) SessionUser(ctx context.Context, token string) (id, name string, ok bool) {
	u, err := s.opt.Store.SessionUser(ctx, auth.HashToken(token), sessionTTL)
	if err != nil {
		return "", "", false
	}
	return u.ID, u.Name, true
}

func (s *Server) listPlans(w http.ResponseWriter, r *http.Request) {
	writeJSON(w, http.StatusOK, map[string]any{"guest": plans.Guest, "free": s.opt.Free, "paid": s.opt.Paid})
}
