package api

import (
	"crypto/subtle"
	"encoding/json"
	"errors"
	"fmt"
	"html"
	"log/slog"
	"net/http"
	"net/url"
	"strings"
	"sync"
	"time"

	"openpack/backend/internal/auth"
	"openpack/backend/internal/store"
)

// guest hands out a signed guest identity for the free lobbies. Nothing is stored.
func (s *Server) guest(w http.ResponseWriter, r *http.Request) {
	if !s.guests.Allow(s.client(r), s.now()) {
		writeError(w, http.StatusTooManyRequests, "slow_down", "Too many requests. Try again in a minute.")
		return
	}
	var body struct {
		Name string `json:"name"`
	}
	if !readJSON(w, r, &body) {
		return
	}
	id := "g_" + store.NewID()
	name, err := auth.CleanName(body.Name)
	if body.Name == "" {
		name, err = "Rider "+strings.ToUpper(id[len(id)-4:]), nil
	}
	if err != nil {
		writeError(w, http.StatusBadRequest, "bad_name", err.Error())
		return
	}
	g := auth.Guest{ID: id, Name: name, ExpiresAt: s.now().Add(guestTTL).UnixMilli()}
	writeJSON(w, http.StatusOK, map[string]any{"guest": g, "token": s.opt.Keyed.GuestToken(g)})
}

func (s *Server) noEmailCodes(w http.ResponseWriter) bool {
	if s.opt.Mailer != nil {
		return false
	}
	writeError(w, http.StatusNotFound, "not_available", "Email codes aren't set up on this server yet. Continue with Google.")
	return true
}

// emailStart sends a six-digit code. The answer is the same whether or not the email has an account.
func (s *Server) emailStart(w http.ResponseWriter, r *http.Request) {
	if s.noEmailCodes(w) {
		return
	}
	var body struct {
		Email string `json:"email"`
	}
	if !readJSON(w, r, &body) {
		return
	}
	email, err := auth.CleanEmail(body.Email)
	if err != nil {
		writeError(w, http.StatusBadRequest, "bad_email", err.Error())
		return
	}
	now := s.now()
	if !s.byClient.Allow(s.client(r), now) || !s.byEmail.Allow(email, now) {
		writeError(w, http.StatusTooManyRequests, "slow_down", "Too many codes asked for. Wait a minute and try again.")
		return
	}
	// A day's codes per address: the form can't be used to fill someone's inbox.
	if !s.codesSent.allowed(email, now, codesSentPerDay, codesSentPerDay) {
		writeError(w, http.StatusTooManyRequests, "slow_down", "Too many codes asked for this address today. Try again tomorrow.")
		return
	}
	s.codesSent.add(email, now)
	code := auth.NewCode()
	if err := s.opt.Store.PutLoginCode(r.Context(), email, s.opt.Keyed.CodeHash(email, code), codeTTL); err != nil {
		s.fail(w, r, err)
		return
	}
	body2 := "Your openpack sign-in code is " + code + ".\n\nIt works for 10 minutes. If you didn't ask for it, ignore this email."
	if err := s.opt.Mailer.Send(r.Context(), email, "Your openpack code: "+code, body2); err != nil {
		s.fail(w, r, err)
		return
	}
	res := map[string]any{"sent": true, "expiresInSeconds": int(codeTTL.Seconds())}
	if s.opt.Dev {
		res["devCode"] = code
	}
	writeJSON(w, http.StatusOK, res)
}

// emailVerify spends the code, creating a free account on first sign-in, and starts a session.
func (s *Server) emailVerify(w http.ResponseWriter, r *http.Request) {
	if s.noEmailCodes(w) {
		return
	}
	var body struct {
		Email string `json:"email"`
		Code  string `json:"code"`
		Name  string `json:"name"`
	}
	if !readJSON(w, r, &body) {
		return
	}
	email, err := auth.CleanEmail(body.Email)
	if err != nil {
		writeError(w, http.StatusBadRequest, "bad_email", err.Error())
		return
	}
	if !s.byClient.Allow(s.client(r), s.now()) {
		writeError(w, http.StatusTooManyRequests, "slow_down", "Too many tries. Wait a minute and try again.")
		return
	}
	// Wrong codes per email across new codes (each new code starts its own 5 tries): 10 an hour and 30
	// a day, so a 6-digit code can't be worn down by asking for code after code.
	if !s.codeFails.allowed(email, s.now(), codeFailsPerHour, codeFailsPerDay) {
		writeError(w, http.StatusTooManyRequests, "too_many_tries", "Too many wrong codes for this email. Try again in an hour.")
		return
	}
	code := strings.TrimSpace(body.Code)
	ok, err := s.opt.Store.CheckLoginCode(r.Context(), email, func(hash []byte) bool { return s.opt.Keyed.CodeMatches(email, code, hash) }, codeAttempts)
	switch {
	case errors.Is(err, store.ErrNotFound):
		writeError(w, http.StatusBadRequest, "code_expired", "That code has expired. Ask for a new one.")
		return
	case errors.Is(err, store.ErrLocked):
		writeError(w, http.StatusTooManyRequests, "too_many_tries", "Too many wrong codes. Ask for a new one.")
		return
	case err != nil:
		s.fail(w, r, err)
		return
	case !ok:
		s.codeFails.add(email, s.now())
		writeError(w, http.StatusBadRequest, "wrong_code", "That code is not right. Check the email and try again.")
		return
	}
	name, err := auth.CleanName(body.Name)
	if err != nil {
		name, _ = auth.CleanName(email[:strings.Index(email, "@")])
		if name == "" {
			name = "Rider"
		}
	}
	u, created, err := s.opt.Store.UserForEmail(r.Context(), email, name)
	if err != nil {
		s.fail(w, r, err)
		return
	}
	token, hash := auth.NewSessionToken()
	if err := s.opt.Store.CreateSession(r.Context(), hash, u.ID, sessionTTL); err != nil {
		s.fail(w, r, err)
		return
	}
	s.setCookie(w, token)
	writeJSON(w, http.StatusOK, map[string]any{"user": u, "plan": s.plan(u), "created": created})
}

func (s *Server) logout(w http.ResponseWriter, r *http.Request) {
	if c, err := r.Cookie(sessionCookie); err == nil && c.Value != "" {
		if err := s.opt.Store.DeleteSession(r.Context(), auth.HashToken(c.Value)); err != nil {
			s.fail(w, r, err)
			return
		}
	}
	s.clearCookie(w)
	w.WriteHeader(http.StatusNoContent)
}

const (
	googleCookie  = "op_google"
	googleFlowTTL = 10 * time.Minute
	// appSignInTTL: how long the iPhone app has to redeem a sign-in Google finished.
	appSignInTTL = 2 * time.Minute
	// appCallback is where the system's sign-in sheet hands a Google sign-in back to the iPhone app.
	appCallback = "openpack://google"
)

// googleRedirect is the redirect URI: the same on the way out and back, as Google requires.
func (s *Server) googleRedirect(r *http.Request) string {
	if s.opt.GoogleRedirect != "" {
		return s.opt.GoogleRedirect
	}
	return s.publicOrigin(r) + "/google/redirect"
}

// googleStart sends the rider to Google to pick an account. ?popup=1: it runs in a window the app
// opened, which ends by telling the app and closing itself. ?app=<S256 challenge>: the iPhone app
// started it in the system's sign-in sheet (Google refuses sign-ins inside an app's web view), and
// it ends by handing the app a code only the app can redeem (googleApp).
func (s *Server) googleStart(w http.ResponseWriter, r *http.Request) {
	f := auth.NewFlow(r.URL.Query().Get("popup") == "1")
	f.App = r.URL.Query().Get("app")
	if f.App != "" && !auth.ValidChallenge(f.App) {
		s.googleDone(w, r, f, "This version of the app can't sign in. Update it and try again.", "")
		return
	}
	if !s.opt.Google.Available() {
		s.googleDone(w, r, f, "Google sign-in isn't set up on this server yet. Use an email code.", "")
		return
	}
	if !s.byClient.Allow(s.client(r), s.now()) {
		s.googleDone(w, r, f, "Too many sign-in attempts. Wait a minute and try again.", "")
		return
	}
	http.SetCookie(w, &http.Cookie{Name: googleCookie, Value: s.opt.Keyed.FlowToken(f, s.now().Add(googleFlowTTL)), Path: "/", MaxAge: int(googleFlowTTL / time.Second), HttpOnly: true, Secure: !s.opt.Dev, SameSite: http.SameSiteLaxMode})
	http.Redirect(w, r, s.opt.Google.AuthCodeURL(s.googleRedirect(r), f), http.StatusFound)
}

// googleCallback is where Google sends the rider back: in the browser that started (the flow
// cookie, whose state must match), it signs in to the account of Google's verified email, the same
// one an email code opens, creating a free account the first time.
func (s *Server) googleCallback(w http.ResponseWriter, r *http.Request) {
	q := r.URL.Query()
	c, err := r.Cookie(googleCookie)
	var f auth.Flow
	if err == nil {
		f, err = s.opt.Keyed.ParseFlow(c.Value, s.now())
	}
	http.SetCookie(w, &http.Cookie{Name: googleCookie, Value: "", Path: "/", MaxAge: -1, HttpOnly: true, Secure: !s.opt.Dev, SameSite: http.SameSiteLaxMode})
	if err != nil || subtle.ConstantTimeCompare([]byte(q.Get("state")), []byte(f.State)) != 1 || f.State == "" {
		s.googleDone(w, r, f, "That Google sign-in expired or was started elsewhere. Try again.", "")
		return
	}
	if q.Get("error") != "" || q.Get("code") == "" {
		s.googleDone(w, r, f, "Google sign-in was cancelled.", "")
		return
	}
	id, err := s.opt.Google.Exchange(r.Context(), q.Get("code"), s.googleRedirect(r), f, s.now())
	if errors.Is(err, auth.ErrGoogleUnverified) {
		s.googleDone(w, r, f, "Google hasn't verified that account's email. Use an email code instead.", "")
		return
	}
	if err != nil {
		slog.Warn("google sign-in", "err", err)
		s.googleDone(w, r, f, "Google sign-in didn't finish. Try again.", "")
		return
	}
	email, err := auth.CleanEmail(id.Email)
	if err != nil {
		s.googleDone(w, r, f, "That Google account's email can't be used here. Use an email code instead.", "")
		return
	}
	name, err := auth.CleanName(id.Name)
	if err != nil || name == "" {
		name, _ = auth.CleanName(email[:strings.Index(email, "@")])
		if name == "" {
			name = "Rider"
		}
	}
	u, _, err := s.opt.Store.UserForEmail(r.Context(), email, name)
	if err != nil {
		s.fail(w, r, err)
		return
	}
	if f.App != "" {
		// The session belongs in the app's web view, not in the sign-in sheet's browser.
		s.googleDone(w, r, f, "", s.opt.Keyed.AppSignInToken(u.ID, f.App, s.now().Add(appSignInTTL)))
		return
	}
	token, hash := auth.NewSessionToken()
	if err := s.opt.Store.CreateSession(r.Context(), hash, u.ID, sessionTTL); err != nil {
		s.fail(w, r, err)
		return
	}
	s.setCookie(w, token)
	s.googleDone(w, r, f, "", "")
}

// googleApp redeems, in the iPhone app's web view, the code a Google sign-in handed the app, with
// the verifier of the challenge the app started it with: a session there, like an email code's.
func (s *Server) googleApp(w http.ResponseWriter, r *http.Request) {
	var body struct {
		Code     string `json:"code"`
		Verifier string `json:"verifier"`
	}
	if !readJSON(w, r, &body) {
		return
	}
	if !s.byClient.Allow(s.client(r), s.now()) {
		writeError(w, http.StatusTooManyRequests, "slow_down", "Too many tries. Wait a minute and try again.")
		return
	}
	id, err := s.opt.Keyed.ParseAppSignIn(body.Code, body.Verifier, s.now())
	if err != nil {
		writeError(w, http.StatusBadRequest, "signin_expired", "That Google sign-in expired. Try again.")
		return
	}
	u, err := s.opt.Store.UserByID(r.Context(), id)
	if errors.Is(err, store.ErrNotFound) {
		writeError(w, http.StatusBadRequest, "signin_expired", "That Google sign-in expired. Try again.")
		return
	}
	if err != nil {
		s.fail(w, r, err)
		return
	}
	token, hash := auth.NewSessionToken()
	if err := s.opt.Store.CreateSession(r.Context(), hash, u.ID, sessionTTL); err != nil {
		s.fail(w, r, err)
		return
	}
	s.setCookie(w, token)
	writeJSON(w, http.StatusOK, map[string]any{"user": u, "plan": s.plan(u)})
}

// googleDone ends a Google sign-in: a popup tells the app's tabs (a BroadcastChannel, as Google's
// pages cut the popup off from its opener) and closes; a whole-page sign-in lands on the account;
// the iPhone app's sheet hands the app its code (or the problem) and closes.
func (s *Server) googleDone(w http.ResponseWriter, r *http.Request, f auth.Flow, problem, appCode string) {
	if f.App != "" {
		query := "code=" + url.QueryEscape(appCode)
		if problem != "" {
			query = "error=" + url.QueryEscape(problem)
		}
		w.Header().Set("Cache-Control", "no-store")
		http.Redirect(w, r, appCallback+"?"+query, http.StatusFound)
		return
	}
	popup := f.Popup
	if !popup {
		query := "signed_in=google"
		if problem != "" {
			query = "signin_error=" + url.QueryEscape(problem)
		}
		http.Redirect(w, r, s.publicOrigin(r)+"/profile/account?"+query, http.StatusFound)
		return
	}
	msg, _ := json.Marshal(map[string]string{"google": map[bool]string{true: "error", false: "ok"}[problem != ""], "message": problem})
	text := "Signed in. You can close this window."
	if problem != "" {
		text = problem
	}
	w.Header().Set("Content-Type", "text/html; charset=utf-8")
	w.Header().Set("Cache-Control", "no-store")
	fmt.Fprintf(w, `<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width"><title>openpack</title><body style="font:16px system-ui;padding:24px;background:#111;color:#eee"><p>%s</p><script>try{new BroadcastChannel("openpack-account").postMessage(%s)}catch(e){}window.close()</script>`, html.EscapeString(text), msg)
}

// codeFailures counts events per email over an hour and a day: wrong sign-in codes, and codes sent
// (in memory: a restart forgets them, which an attacker can't cause).
type codeFailures struct {
	mu sync.Mutex
	m  map[string][]time.Time
}

var (
	codeFailsPerHour = 10
	codeFailsPerDay  = 30
	codesSentPerDay  = 10
)

func (c *codeFailures) allowed(email string, now time.Time, perHour, perDay int) bool {
	c.mu.Lock()
	defer c.mu.Unlock()
	hour, day := 0, 0
	for _, t := range c.m[email] {
		if now.Sub(t) < time.Hour {
			hour++
		}
		if now.Sub(t) < 24*time.Hour {
			day++
		}
	}
	return hour < perHour && day < perDay
}

func (c *codeFailures) add(email string, now time.Time) {
	c.mu.Lock()
	defer c.mu.Unlock()
	if c.m == nil {
		c.m = map[string][]time.Time{}
	}
	kept := c.m[email][:0]
	for _, t := range c.m[email] {
		if now.Sub(t) < 24*time.Hour {
			kept = append(kept, t)
		}
	}
	c.m[email] = append(kept, now)
	if len(c.m) > 100000 { // forget the oldest-looking half rather than grow without end
		for k := range c.m {
			delete(c.m, k)
			if len(c.m) <= 50000 {
				break
			}
		}
	}
}
