package api

import (
	"bytes"
	"context"
	"crypto/sha256"
	"encoding/base64"
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"net/url"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"openpack/backend/internal/auth"
	"openpack/backend/internal/mail"
	"openpack/backend/internal/plans"
	"openpack/backend/internal/store"
)

// fakeGoogle plays Google's consent page and token endpoint: the token answers only our client,
// the code it handed out, the redirect URI and the PKCE verifier of that sign-in.
type fakeGoogle struct {
	*httptest.Server
	email, name string
	verified    any    // email_verified claim
	aud         string // empty: our client id
	nonce       string // empty: the sign-in's
	challenge   string
	sentNonce   string
}

const testRedirect = "http://localhost:3000/google/redirect"

func newFakeGoogle(t *testing.T) *fakeGoogle {
	g := &fakeGoogle{email: "Gia@Example.com", name: "Gia", verified: true}
	g.Server = httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		r.ParseForm()
		sum := sha256.Sum256([]byte(r.PostForm.Get("code_verifier")))
		if r.URL.Path != "/token" || r.PostForm.Get("client_id") != "gid" || r.PostForm.Get("client_secret") != "gsecret" || r.PostForm.Get("code") != "good" ||
			r.PostForm.Get("redirect_uri") != testRedirect || r.PostForm.Get("grant_type") != "authorization_code" || base64.RawURLEncoding.EncodeToString(sum[:]) != g.challenge {
			http.Error(w, `{"error":"invalid_grant"}`, http.StatusBadRequest)
			return
		}
		aud, nonce := g.aud, g.nonce
		if aud == "" {
			aud = "gid"
		}
		if nonce == "" {
			nonce = g.sentNonce
		}
		claims, _ := json.Marshal(map[string]any{"iss": "https://accounts.google.com", "aud": aud, "sub": "g-123", "email": g.email, "email_verified": g.verified,
			"given_name": g.name, "name": g.name + " Surname", "nonce": nonce, "exp": time.Now().Add(time.Hour).Unix()})
		header := base64.RawURLEncoding.EncodeToString([]byte(`{"alg":"RS256"}`))
		json.NewEncoder(w).Encode(map[string]string{"id_token": header + "." + base64.RawURLEncoding.EncodeToString(claims) + ".sig", "access_token": "at"})
	}))
	t.Cleanup(g.Close)
	return g
}

func googleEnv(t *testing.T, g *fakeGoogle) *env {
	t.Helper()
	db, err := store.Open(context.Background(), filepath.Join(t.TempDir(), "test.db"))
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { db.Close() })
	keyed := auth.NewKeyed(bytes.Repeat([]byte{7}, 32))
	opt := Options{Store: db, Keyed: keyed, Mailer: mail.Log{}, Dev: true, Origins: []string{"http://localhost:3000"}, Free: plans.Free}
	if g != nil {
		opt.Google = auth.Google{ClientID: "gid", ClientSecret: "gsecret", AuthURL: g.URL + "/auth", TokenURL: g.URL + "/token"}
	}
	srv := httptest.NewServer(New(opt).Handler())
	t.Cleanup(srv.Close)
	return &env{t: t, srv: srv, store: db, keyed: keyed}
}

// googleStart follows the app's link to Google and returns the consent page's query.
func (r *rider) googleStart(g *fakeGoogle, popup bool) url.Values {
	r.e.t.Helper()
	path := "/api/v1/auth/google/start"
	if popup {
		path += "?popup=1"
	}
	res := r.noFollow(path)
	loc, _ := url.Parse(res.Header.Get("Location"))
	q := loc.Query()
	if res.StatusCode != 302 || !strings.HasPrefix(loc.String(), g.URL+"/auth") || q.Get("client_id") != "gid" || q.Get("redirect_uri") != testRedirect ||
		q.Get("scope") != "openid email profile" || q.Get("code_challenge_method") != "S256" || q.Get("state") == "" || q.Get("nonce") == "" {
		r.e.t.Fatalf("start → %d %s", res.StatusCode, loc)
	}
	g.challenge, g.sentNonce = q.Get("code_challenge"), q.Get("nonce")
	return q
}

func (r *rider) noFollow(path string) *http.Response {
	r.e.t.Helper()
	c := &http.Client{Jar: r.c.Jar, CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse }}
	res, err := c.Get(r.e.srv.URL + path)
	if err != nil {
		r.e.t.Fatal(err)
	}
	return res
}

func (r *rider) googleBack(query string) (status int, location, body string) {
	r.e.t.Helper()
	res := r.noFollow("/google/redirect?" + query)
	defer res.Body.Close()
	b, _ := io.ReadAll(res.Body)
	return res.StatusCode, res.Header.Get("Location"), string(b)
}

func TestGoogleSignsInToTheEmailsAccount(t *testing.T) {
	g := newFakeGoogle(t)
	e := googleEnv(t, g)
	r := e.rider()
	var guest struct {
		User   any
		SignIn struct{ Google bool }
	}
	r.do("GET", "/api/v1/session", nil, &guest)
	if guest.User != nil || !guest.SignIn.Google {
		t.Fatalf("signed-out session = %+v", guest)
	}
	q := r.googleStart(g, false)
	// A state from elsewhere doesn't sign in.
	if _, loc, _ := r.googleBack("code=good&state=forged"); !strings.Contains(loc, "/profile/account?signin_error=") {
		t.Fatalf("forged state → %s", loc)
	}
	// That spent the flow: the real state alone, without its cookie, doesn't either.
	if _, loc, _ := r.googleBack("code=good&state=" + url.QueryEscape(q.Get("state"))); !strings.Contains(loc, "signin_error=") {
		t.Fatalf("state without its cookie → %s", loc)
	}
	q = r.googleStart(g, false)
	_, loc, _ := r.googleBack("code=good&state=" + url.QueryEscape(q.Get("state")))
	if loc != "http://localhost:3000/profile/account?signed_in=google" {
		t.Fatalf("callback → %s", loc)
	}
	var me struct {
		User store.User
		Plan plans.Plan
	}
	if r.do("GET", "/api/v1/session", nil, &me); me.User.Email != "gia@example.com" || me.User.Name != "Gia" || me.Plan.Tier != "free" {
		t.Fatalf("signed in as %+v %+v", me.User, me.Plan)
	}
	// An email code for the same address opens the same account.
	other := e.rider()
	if u := other.signIn("gia@example.com", "Someone"); u.ID != me.User.ID {
		t.Fatalf("email account %s, Google account %s", u.ID, me.User.ID)
	}
}

func TestGooglePopupTellsTheApp(t *testing.T) {
	g := newFakeGoogle(t)
	e := googleEnv(t, g)
	r := e.rider()
	q := r.googleStart(g, true)
	status, _, body := r.googleBack("code=good&state=" + url.QueryEscape(q.Get("state")))
	if status != 200 || !strings.Contains(body, `BroadcastChannel("openpack-account").postMessage({"google":"ok","message":""})`) || !strings.Contains(body, "window.close()") {
		t.Fatalf("popup page %d: %s", status, body)
	}
	var me struct{ User *store.User }
	if r.do("GET", "/api/v1/session", nil, &me); me.User == nil {
		t.Fatal("popup didn't sign in")
	}
	// Cancelled at Google: the popup says so.
	q = r.googleStart(g, true)
	if _, _, body := r.googleBack("error=access_denied&state=" + url.QueryEscape(q.Get("state"))); !strings.Contains(body, `"google":"error"`) || !strings.Contains(body, "cancelled") {
		t.Fatalf("cancelled popup: %s", body)
	}
}

func TestGoogleRefusesWhatItCantTrust(t *testing.T) {
	g := newFakeGoogle(t)
	e := googleEnv(t, g)
	cases := []struct {
		name string
		set  func()
		want string
	}{
		{"unverified email", func() { g.verified = false }, "verified"},
		{"another app's token", func() { g.aud = "someone-else" }, "didn"},
		{"another sign-in's nonce", func() { g.nonce = "replayed" }, "didn"},
		{"a code Google didn't give", nil, "didn"},
	}
	for _, c := range cases {
		g.verified, g.aud, g.nonce = true, "", ""
		code := "good"
		if c.set != nil {
			c.set()
		} else {
			code = "stolen"
		}
		r := e.rider()
		q := r.googleStart(g, false)
		_, loc, _ := r.googleBack("code=" + code + "&state=" + url.QueryEscape(q.Get("state")))
		msg, _ := url.QueryUnescape(strings.TrimPrefix(loc, "http://localhost:3000/profile/account?signin_error="))
		if !strings.Contains(loc, "signin_error=") || !strings.Contains(msg, c.want) {
			t.Fatalf("%s → %s", c.name, loc)
		}
		var me struct{ User *store.User }
		if r.do("GET", "/api/v1/session", nil, &me); me.User != nil {
			t.Fatalf("%s signed in", c.name)
		}
	}
	// "true" as a string, as older tokens send it, counts.
	g.verified, g.aud, g.nonce = "true", "", ""
	r := e.rider()
	q := r.googleStart(g, false)
	if _, loc, _ := r.googleBack("code=good&state=" + url.QueryEscape(q.Get("state"))); !strings.HasSuffix(loc, "signed_in=google") {
		t.Fatalf(`email_verified "true" → %s`, loc)
	}
}

func TestGoogleNotSetUp(t *testing.T) {
	e := googleEnv(t, nil)
	r := e.rider()
	var s struct{ SignIn struct{ Google bool } }
	if r.do("GET", "/api/v1/session", nil, &s); s.SignIn.Google {
		t.Fatal("offered Google without a client")
	}
	if loc := r.noFollow("/api/v1/auth/google/start").Header.Get("Location"); !strings.Contains(loc, "signin_error=") {
		t.Fatalf("start without a client → %s", loc)
	}
}

func TestGoogleOnlyServerTurnsEmailCodesOff(t *testing.T) {
	g := newFakeGoogle(t)
	db, err := store.Open(context.Background(), filepath.Join(t.TempDir(), "test.db"))
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { db.Close() })
	srv := httptest.NewServer(New(Options{Store: db, Keyed: auth.NewKeyed(bytes.Repeat([]byte{7}, 32)), Origins: []string{"http://localhost:3000"},
		Google: auth.Google{ClientID: "gid", ClientSecret: "gsecret", AuthURL: g.URL + "/auth", TokenURL: g.URL + "/token"}}).Handler())
	t.Cleanup(srv.Close)
	e := &env{t: t, srv: srv, store: db}
	r := e.rider()
	var s struct{ SignIn struct{ Google, Email bool } }
	if r.do("GET", "/api/v1/session", nil, &s); !s.SignIn.Google || s.SignIn.Email {
		t.Fatalf("Google-only server offers %+v", s.SignIn)
	}
	for _, path := range []string{"/api/v1/auth/email/start", "/api/v1/auth/email/verify"} {
		req, _ := http.NewRequest("POST", srv.URL+path, strings.NewReader(`{"email":"a@b.co","code":"123456"}`))
		req.Header.Set("Content-Type", "application/json")
		req.Header.Set("Origin", "http://localhost:3000")
		res, err := http.DefaultClient.Do(req)
		if err != nil || res.StatusCode != http.StatusNotFound {
			t.Fatalf("%s → %v %v", path, res.StatusCode, err)
		}
	}
}

// The iPhone app signs in through the system's sign-in sheet (Google refuses web views): the sheet
// ends at openpack://google with a code, and only the app, holding the verifier, turns it into a
// session in its own web view.
func TestGoogleAppSignIn(t *testing.T) {
	g := newFakeGoogle(t)
	e := googleEnv(t, g)
	sheet, app := e.rider(), e.rider()
	verifier := "app-verifier-0123456789-abcdefghijklmnopqrstuvwxyz"
	sum := sha256.Sum256([]byte(verifier))
	challenge := base64.RawURLEncoding.EncodeToString(sum[:])
	startApp := func() url.Values {
		res := sheet.noFollow("/api/v1/auth/google/start?app=" + challenge)
		loc, _ := url.Parse(res.Header.Get("Location"))
		q := loc.Query()
		if res.StatusCode != 302 || !strings.HasPrefix(loc.String(), g.URL+"/auth") || q.Get("redirect_uri") != testRedirect {
			t.Fatalf("app start → %d %s", res.StatusCode, loc)
		}
		g.challenge, g.sentNonce = q.Get("code_challenge"), q.Get("nonce")
		return q
	}
	q := startApp()
	_, loc, _ := sheet.googleBack("code=good&state=" + url.QueryEscape(q.Get("state")))
	back, _ := url.Parse(loc)
	code := back.Query().Get("code")
	if back.Scheme != "openpack" || back.Host != "google" || !strings.HasPrefix(code, "a1.") {
		t.Fatalf("app callback → %s", loc)
	}
	var s struct{ User *store.User }
	if sheet.do("GET", "/api/v1/session", nil, &s); s.User != nil {
		t.Fatal("the sign-in sheet's browser got a session")
	}
	if st := app.do("POST", "/api/v1/auth/google/app", map[string]string{"code": code, "verifier": "someone-else"}, nil); st != 400 {
		t.Fatalf("wrong verifier → %d", st)
	}
	var in struct{ User store.User }
	if st := app.do("POST", "/api/v1/auth/google/app", map[string]string{"code": code, "verifier": verifier}, &in); st != 200 || in.User.Email != "gia@example.com" {
		t.Fatalf("redeem → %d %+v", st, in.User)
	}
	if app.do("GET", "/api/v1/session", nil, &s); s.User == nil || s.User.ID != in.User.ID {
		t.Fatal("the app's web view isn't signed in")
	}
	// Cancelled at Google, or a broken challenge: the app hears why.
	q = startApp()
	if _, loc, _ := sheet.googleBack("error=access_denied&state=" + url.QueryEscape(q.Get("state"))); !strings.HasPrefix(loc, "openpack://google?error=") || !strings.Contains(loc, "cancelled") {
		t.Fatalf("cancelled app sign-in → %s", loc)
	}
	if loc := sheet.noFollow("/api/v1/auth/google/start?app=nope").Header.Get("Location"); !strings.HasPrefix(loc, "openpack://google?error=") {
		t.Fatalf("bad challenge → %s", loc)
	}
}
