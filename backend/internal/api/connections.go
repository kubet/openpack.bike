package api

import (
	"context"
	"errors"
	"log/slog"
	"net"
	"net/http"
	"net/url"
	"regexp"
	"strconv"
	"strings"
	"time"

	"openpack/backend/internal/auth"
	"openpack/backend/internal/connect"
	"openpack/backend/internal/store"
)

// Apps a rider connects so finished rides go there by themselves.

type appState struct {
	Available bool   `json:"available"`
	Connected bool   `json:"connected"`
	Account   string `json:"account,omitempty"`
}

func (s *Server) listConnections(w http.ResponseWriter, r *http.Request, u store.User) {
	conns, err := s.opt.Store.Connections(r.Context(), u.ID)
	if err != nil {
		s.fail(w, r, err)
		return
	}
	apps := map[string]appState{"intervals": {Available: true}, "strava": {Available: s.opt.Strava.Available()}}
	for _, c := range conns {
		a := apps[c.Provider]
		a.Connected, a.Account = true, c.Account
		apps[c.Provider] = a
	}
	writeJSON(w, http.StatusOK, map[string]any{"apps": apps})
}

var intervalsAthlete = regexp.MustCompile(`^i?[0-9]{1,12}$`)

func (s *Server) connectIntervals(w http.ResponseWriter, r *http.Request, u store.User) {
	if !s.intervalsPace.Allow(u.ID, s.now()) {
		writeError(w, http.StatusTooManyRequests, "slow_down", "Too many tries. Wait a minute and try again.")
		return
	}
	var body struct {
		AthleteID string `json:"athleteId"`
		APIKey    string `json:"apiKey"`
	}
	if !readJSON(w, r, &body) {
		return
	}
	creds := connect.IntervalsCreds{AthleteID: strings.TrimSpace(body.AthleteID), APIKey: strings.TrimSpace(body.APIKey)}
	if !intervalsAthlete.MatchString(creds.AthleteID) || len(creds.APIKey) < 8 || len(creds.APIKey) > 200 {
		writeError(w, http.StatusBadRequest, "bad_credentials", "Enter the athlete id (like i12345) and the API key from intervals.icu → Settings → Developer.")
		return
	}
	name, err := s.opt.Intervals.Verify(r.Context(), creds)
	if err != nil {
		writeError(w, http.StatusBadRequest, "not_accepted", err.Error()+".")
		return
	}
	sealed, err := s.opt.Sealer.Seal(creds)
	if err != nil {
		s.fail(w, r, err)
		return
	}
	if err := s.opt.Store.PutConnection(r.Context(), u.ID, store.Connection{Provider: "intervals", Account: name, Secret: sealed}); err != nil {
		s.fail(w, r, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"connected": true, "account": name})
}

func (s *Server) disconnect(w http.ResponseWriter, r *http.Request, u store.User) {
	provider := r.PathValue("provider")
	if provider != "intervals" && provider != "strava" {
		writeError(w, http.StatusNotFound, "no_app", "No such app.")
		return
	}
	if provider == "strava" {
		s.stravaLetGo(r.Context(), u.ID)
	}
	if err := s.opt.Store.DeleteConnection(r.Context(), u.ID, provider); err != nil && !errors.Is(err, store.ErrNotFound) {
		s.fail(w, r, err)
		return
	}
	w.WriteHeader(http.StatusNoContent)
}

// stravaLetGo takes openpack off the rider's Strava account (Deauthorize) as best it can: a Strava
// that doesn't answer in a few seconds doesn't hold up a disconnect or an account's deletion.
func (s *Server) stravaLetGo(ctx context.Context, userID string) {
	if !s.opt.Strava.Available() {
		return
	}
	conn, err := s.opt.Store.Connection(ctx, userID, "strava")
	if err != nil {
		return
	}
	var c connect.StravaCreds
	if s.opt.Sealer.Open(conn.Secret, &c) != nil {
		return
	}
	ctx, cancel := context.WithTimeout(context.WithoutCancel(ctx), 5*time.Second)
	defer cancel()
	if err := s.opt.Strava.Deauthorize(ctx, c, time.Now()); err != nil {
		slog.Warn("strava deauthorize", "error", err)
	}
}

// publicOrigin is the site the rider is on (the game server passes its host along), when it is one
// of ours; the first configured origin otherwise.
func (s *Server) publicOrigin(r *http.Request) string {
	host, _, _ := net.SplitHostPort(r.RemoteAddr)
	if ip := net.ParseIP(host); ip != nil && ip.IsLoopback() {
		if fwd := r.Header.Get("X-Forwarded-Host"); fwd != "" {
			proto := r.Header.Get("X-Forwarded-Proto")
			if proto == "" {
				proto = "http"
			}
			if o := proto + "://" + fwd; s.origins[o] {
				return o
			}
		}
	}
	if len(s.opt.Origins) > 0 {
		return strings.TrimRight(s.opt.Origins[0], "/")
	}
	return "http://localhost:3000"
}

// stravaStart sends the rider to Strava to allow uploads.
func (s *Server) stravaStart(w http.ResponseWriter, r *http.Request, u store.User) {
	if !s.opt.Strava.Available() {
		writeError(w, http.StatusNotFound, "not_available", "Strava isn't set up on this server yet.")
		return
	}
	origin := s.publicOrigin(r)
	state := s.opt.Keyed.StateToken(u.ID, s.now().Add(10*time.Minute))
	http.Redirect(w, r, s.opt.Strava.AuthURL(origin+"/api/v1/connect/strava/callback", state), http.StatusFound)
}

// stravaCallback is where Strava sends the rider back; it lands them on the start page.
func (s *Server) stravaCallback(w http.ResponseWriter, r *http.Request) {
	origin := s.publicOrigin(r)
	back := func(query string) { http.Redirect(w, r, origin+"/?"+query, http.StatusFound) }
	q := r.URL.Query()
	userID, err := s.opt.Keyed.ParseState(q.Get("state"), s.now())
	if err != nil {
		back("connect_error=" + url.QueryEscape("That Strava sign-in expired. Try connecting again."))
		return
	}
	// The browser coming back must be the account that asked: a link to Strava made by one account and
	// opened by another would otherwise put the second one's Strava on the first one's account.
	if c, err := r.Cookie(sessionCookie); err != nil || c.Value == "" {
		back("connect_error=" + url.QueryEscape("Sign in, then connect Strava from your account."))
		return
	} else if u, err := s.opt.Store.SessionUser(r.Context(), auth.HashToken(c.Value), sessionTTL); err != nil || u.ID != userID {
		back("connect_error=" + url.QueryEscape("Sign in, then connect Strava from your account."))
		return
	}
	if q.Get("error") != "" || !strings.Contains(q.Get("scope"), "activity:write") {
		back("connect_error=" + url.QueryEscape("Strava wasn't allowed to receive rides. Try again and keep “Upload your activities” ticked."))
		return
	}
	creds, name, err := s.opt.Strava.Exchange(r.Context(), q.Get("code"))
	if err != nil {
		back("connect_error=" + url.QueryEscape("Strava didn't finish connecting. Try again."))
		return
	}
	sealed, err := s.opt.Sealer.Seal(creds)
	if err == nil {
		err = s.opt.Store.PutConnection(r.Context(), userID, store.Connection{Provider: "strava", Account: name, Secret: sealed})
	}
	if err != nil {
		s.fail(w, r, err)
		return
	}
	back("connected=strava")
}

var isoDay = regexp.MustCompile(`^\d{4}-\d{2}-\d{2}$`)

// plannedWorkouts: the workouts on the rider's intervals.icu calendar from a day (their local date)
// for `days` days (1-7, default 1: the week ahead is the most asked), ready for the workout player;
// riding one pairs the upload with it.
func (s *Server) plannedWorkouts(w http.ResponseWriter, r *http.Request, u store.User) {
	day := r.URL.Query().Get("date")
	start, err := time.Parse("2006-01-02", day)
	if err != nil || !isoDay.MatchString(day) {
		writeError(w, http.StatusBadRequest, "bad_date", "Give the day as YYYY-MM-DD.")
		return
	}
	days := 1
	if v := r.URL.Query().Get("days"); v != "" {
		if days, err = strconv.Atoi(v); err != nil || days < 1 || days > 7 {
			writeError(w, http.StatusBadRequest, "bad_days", "Ask for 1 to 7 days.")
			return
		}
	}
	conn, err := s.opt.Store.Connection(r.Context(), u.ID, "intervals")
	if errors.Is(err, store.ErrNotFound) {
		writeError(w, http.StatusNotFound, "not_connected", "Connect intervals.icu to ride its planned workouts.")
		return
	}
	if err != nil {
		s.fail(w, r, err)
		return
	}
	var creds connect.IntervalsCreds
	if err := s.opt.Sealer.Open(conn.Secret, &creds); err != nil {
		s.fail(w, r, err)
		return
	}
	workouts, err := s.opt.Intervals.Planned(r.Context(), creds, day, start.AddDate(0, 0, days-1).Format("2006-01-02"))
	if err != nil {
		writeError(w, http.StatusBadGateway, "intervals_unavailable", "intervals.icu didn't send the calendar. Try again in a moment.")
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"workouts": workouts})
}
