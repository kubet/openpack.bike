package api

import (
	"bytes"
	"context"
	"encoding/binary"
	"encoding/json"
	"fmt"
	"io"
	"mime/multipart"
	"net/http"
	"net/http/cookiejar"
	"net/http/httptest"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"openpack/backend/internal/auth"
	"openpack/backend/internal/mail"
	"openpack/backend/internal/plans"
	"openpack/backend/internal/progress"
	"openpack/backend/internal/store"
)

type env struct {
	t     *testing.T
	srv   *httptest.Server
	api   *Server
	store *store.Store
	keyed auth.Keyed
}

func newEnv(t *testing.T, free plans.Plan, with ...func(*Options)) *env {
	t.Helper()
	db, err := store.Open(context.Background(), filepath.Join(t.TempDir(), "test.db"))
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { db.Close() })
	keyed := auth.NewKeyed(bytes.Repeat([]byte{7}, 32))
	opt := Options{Store: db, Keyed: keyed, Mailer: mail.Log{}, Dev: true, Origins: []string{"http://localhost:3000"}, Free: free}
	for _, f := range with {
		f(&opt)
	}
	api := New(opt)
	srv := httptest.NewServer(api.Handler())
	t.Cleanup(srv.Close)
	return &env{t: t, srv: srv, api: api, store: db, keyed: keyed}
}

// rider is one browser: its own cookie jar.
type rider struct {
	e *env
	c *http.Client
}

func (e *env) rider() *rider {
	jar, _ := cookiejar.New(nil)
	return &rider{e: e, c: &http.Client{Jar: jar}}
}

func (r *rider) do(method, path string, body any, out any) int {
	r.e.t.Helper()
	var rd io.Reader
	if body != nil {
		b, _ := json.Marshal(body)
		rd = bytes.NewReader(b)
	}
	req, _ := http.NewRequest(method, r.e.srv.URL+path, rd)
	if body != nil {
		req.Header.Set("Content-Type", "application/json")
	}
	res, err := r.c.Do(req)
	if err != nil {
		r.e.t.Fatal(err)
	}
	defer res.Body.Close()
	if out != nil {
		json.NewDecoder(res.Body).Decode(out)
	}
	return res.StatusCode
}

// signIn runs the email-code flow and returns the new user.
func (r *rider) signIn(email, name string) store.User {
	r.e.t.Helper()
	var start struct{ DevCode string }
	if st := r.do("POST", "/api/v1/auth/email/start", map[string]string{"email": email}, &start); st != 200 || len(start.DevCode) != 6 {
		r.e.t.Fatalf("start: %d %q", st, start.DevCode)
	}
	var verify struct{ User store.User }
	if st := r.do("POST", "/api/v1/auth/email/verify", map[string]string{"email": email, "code": start.DevCode, "name": name}, &verify); st != 200 {
		r.e.t.Fatalf("verify: %d", st)
	}
	return verify.User
}

// fitFile is a minimal valid FIT file of n data bytes.
func fitFile(n int) []byte {
	b := make([]byte, 14+n+2)
	b[0] = 14
	binary.LittleEndian.PutUint32(b[4:8], uint32(n))
	copy(b[8:12], ".FIT")
	return b
}

func (r *rider) uploadRide(ride map[string]any, fit []byte) (int, map[string]any) {
	r.e.t.Helper()
	var buf bytes.Buffer
	mw := multipart.NewWriter(&buf)
	summary, _ := json.Marshal(ride)
	mw.WriteField("ride", string(summary))
	fw, _ := mw.CreateFormFile("fit", "ride.fit")
	fw.Write(fit)
	mw.Close()
	req, _ := http.NewRequest("POST", r.e.srv.URL+"/api/v1/me/rides", &buf)
	req.Header.Set("Content-Type", mw.FormDataContentType())
	res, err := r.c.Do(req)
	if err != nil {
		r.e.t.Fatal(err)
	}
	defer res.Body.Close()
	var out map[string]any
	json.NewDecoder(res.Body).Decode(&out)
	return res.StatusCode, out
}

// uploadRideFinal saves a ride the rider has left, ridden on a trainer: it goes to their connected apps.
func (r *rider) uploadRideFinal(ride map[string]any, fit []byte) (int, map[string]any) {
	return r.uploadRideFinalStream(ride, fit, steadyStream(600))
}

// uploadRideFinalStream saves a ride the rider has left with these seconds (nil: none).
func (r *rider) uploadRideFinalStream(ride map[string]any, fit, stream []byte) (int, map[string]any) {
	r.e.t.Helper()
	var buf bytes.Buffer
	mw := multipart.NewWriter(&buf)
	summary, _ := json.Marshal(ride)
	mw.WriteField("ride", string(summary))
	mw.WriteField("final", "1")
	fw, _ := mw.CreateFormFile("fit", "ride.fit")
	fw.Write(fit)
	if stream != nil {
		sw, _ := mw.CreateFormFile("stream", "ride.json.gz")
		sw.Write(stream)
	}
	mw.Close()
	req, _ := http.NewRequest("POST", r.e.srv.URL+"/api/v1/me/rides", &buf)
	req.Header.Set("Content-Type", mw.FormDataContentType())
	res, err := r.c.Do(req)
	if err != nil {
		r.e.t.Fatal(err)
	}
	defer res.Body.Close()
	var out map[string]any
	json.NewDecoder(res.Body).Decode(&out)
	return res.StatusCode, out
}

func ride(clientID string, startedAt time.Time, km float64) map[string]any {
	return map[string]any{"clientId": clientID, "routeKey": "route_abc", "routeName": "Danube loop", "startedAt": startedAt.UnixMilli(),
		"movingSeconds": 1800, "distanceMeters": km * 1000, "climbMeters": 120, "energyKilojoules": 400, "laps": 1}
}

func TestSignInWithEmailCode(t *testing.T) {
	e := newEnv(t, plans.Free)
	r := e.rider()
	if st := r.do("GET", "/api/v1/me", nil, nil); st != 401 {
		t.Fatalf("signed out /me = %d, want 401", st)
	}
	u := r.signIn("Ana@Example.com", "Ana")
	if u.Email != "ana@example.com" || u.Tier != "free" || u.Name != "Ana" || len(u.FriendCode) != 9 {
		t.Fatalf("user = %+v", u)
	}
	var me struct {
		User store.User
		Plan plans.Plan
	}
	if st := r.do("GET", "/api/v1/me", nil, &me); st != 200 || me.User.ID != u.ID || me.Plan.RideDays != 60 {
		t.Fatalf("me = %d %+v", st, me)
	}
	// Signing in again reaches the same account.
	if again := e.rider().signIn("ana@example.com", ""); again.ID != u.ID {
		t.Fatalf("second sign-in made a new account")
	}
	if st := r.do("POST", "/api/v1/auth/logout", nil, nil); st != 204 {
		t.Fatalf("logout = %d", st)
	}
	if st := r.do("GET", "/api/v1/me", nil, nil); st != 401 {
		t.Fatalf("after logout /me = %d", st)
	}
}

func TestWrongCodesLockTheCode(t *testing.T) {
	e := newEnv(t, plans.Free)
	r := e.rider()
	var start struct{ DevCode string }
	r.do("POST", "/api/v1/auth/email/start", map[string]string{"email": "bo@example.com"}, &start)
	wrong := "000000"
	if start.DevCode == wrong {
		wrong = "111111"
	}
	for i := 0; i < codeAttempts; i++ {
		var out struct{ Error struct{ Code string } }
		if st := r.do("POST", "/api/v1/auth/email/verify", map[string]string{"email": "bo@example.com", "code": wrong}, &out); st != 400 || out.Error.Code != "wrong_code" {
			t.Fatalf("try %d: %d %s", i, st, out.Error.Code)
		}
	}
	var out struct{ Error struct{ Code string } }
	if st := r.do("POST", "/api/v1/auth/email/verify", map[string]string{"email": "bo@example.com", "code": start.DevCode}, &out); st != 429 || out.Error.Code != "too_many_tries" {
		t.Fatalf("right code after lock: %d %s", st, out.Error.Code)
	}
}

func TestGuestTokensNeedNoStorage(t *testing.T) {
	e := newEnv(t, plans.Free)
	var out struct {
		Guest auth.Guest
		Token string
	}
	if st := e.rider().do("POST", "/api/v1/auth/guest", map[string]string{"name": "  Mia  "}, &out); st != 200 {
		t.Fatalf("guest = %d", st)
	}
	g, err := e.keyed.ParseGuest(out.Token, time.Now())
	if err != nil || g.Name != "Mia" || g.ID != out.Guest.ID || !strings.HasPrefix(g.ID, "g_") {
		t.Fatalf("parse = %+v %v", g, err)
	}
	if _, err := e.keyed.ParseGuest(out.Token[:len(out.Token)-2]+"xx", time.Now()); err == nil {
		t.Fatal("a tampered guest token was accepted")
	}
	if _, err := e.keyed.ParseGuest(out.Token, time.Now().Add(31*24*time.Hour)); err == nil {
		t.Fatal("an expired guest token was accepted")
	}
}

func TestOtherSitesCannotChangeAnything(t *testing.T) {
	e := newEnv(t, plans.Free)
	req, _ := http.NewRequest("POST", e.srv.URL+"/api/v1/auth/email/start", strings.NewReader(`{"email":"x@example.com"}`))
	req.Header.Set("Content-Type", "application/json")
	req.Header.Set("Origin", "https://evil.example")
	res, _ := http.DefaultClient.Do(req)
	if res.StatusCode != 403 {
		t.Fatalf("cross-site POST = %d, want 403", res.StatusCode)
	}
	// A form post (no JSON) can't sign anyone in either.
	req, _ = http.NewRequest("POST", e.srv.URL+"/api/v1/auth/email/start", strings.NewReader(`email=x@example.com`))
	req.Header.Set("Content-Type", "application/x-www-form-urlencoded")
	res, _ = http.DefaultClient.Do(req)
	if res.StatusCode != 415 {
		t.Fatalf("form POST = %d, want 415", res.StatusCode)
	}
}

func TestPreferencesKeepTheLatestDevice(t *testing.T) {
	e := newEnv(t, plans.Free)
	r := e.rider()
	r.signIn("cy@example.com", "Cy")
	var put struct{ Version int64 }
	if st := r.do("PUT", "/api/v1/me/preferences", map[string]any{"preferences": map[string]any{"pack": "strong"}, "version": 0}, &put); st != 200 || put.Version != 1 {
		t.Fatalf("put = %d %+v", st, put)
	}
	// A second device still holding version 0 is told to reload, not allowed to overwrite.
	if st := r.do("PUT", "/api/v1/me/preferences", map[string]any{"preferences": map[string]any{"pack": "off"}, "version": 0}, nil); st != 409 {
		t.Fatalf("stale put = %d, want 409", st)
	}
	var got struct {
		Preferences map[string]string
		Version     int64
	}
	r.do("GET", "/api/v1/me/preferences", nil, &got)
	if got.Preferences["pack"] != "strong" || got.Version != 1 {
		t.Fatalf("get = %+v", got)
	}
	if st := r.do("PUT", "/api/v1/me/preferences", map[string]any{"preferences": []int{1}, "version": 1}, nil); st != 400 {
		t.Fatalf("array preferences = %d, want 400", st)
	}
}

func TestRidesKeepAWindowAndLifetimeTotals(t *testing.T) {
	small := plans.Free
	small.MaxRides = 3
	e := newEnv(t, small)
	r := e.rider()
	u := r.signIn("di@example.com", "Di")
	day := 24 * time.Hour
	now := time.Now()
	for i := 0; i < 4; i++ {
		if st, out := r.uploadRide(ride(fmt.Sprintf("local-%d", i), now.Add(-time.Duration(4-i)*day), 10), fitFile(100)); st != 200 {
			t.Fatalf("upload %d = %d %v", i, st, out)
		}
	}
	var list struct{ Rides []store.Ride }
	r.do("GET", "/api/v1/me/rides", nil, &list)
	if len(list.Rides) != 3 || list.Rides[0].ClientID != "local-3" || list.Rides[2].ClientID != "local-1" {
		t.Fatalf("kept rides = %+v", list.Rides)
	}
	// Saving the newest ride again (it went on) replaces it; totals move by the difference only.
	if st, _ := r.uploadRide(ride("local-3", now.Add(-day), 25), fitFile(200)); st != 200 {
		t.Fatalf("re-save = %d", st)
	}
	var me struct{ Totals store.Totals }
	r.do("GET", "/api/v1/me", nil, &me)
	if me.Totals.Rides != 4 || me.Totals.DistanceM != 55_000 {
		t.Fatalf("totals = %+v, want 4 rides, 55 km", me.Totals)
	}
	// The FIT comes back; a free ride expires 60 days after it started, and the sweep removes it.
	r.do("GET", "/api/v1/me/rides", nil, &list)
	res, _ := r.c.Get(e.srv.URL + "/api/v1/me/rides/" + list.Rides[0].ID + "/fit")
	fit, _ := io.ReadAll(res.Body)
	res.Body.Close()
	if len(fit) != 216 || list.Rides[0].ExpiresAt == nil {
		t.Fatalf("fit %d bytes, expires %v", len(fit), list.Rides[0].ExpiresAt)
	}
	// Kept: rides started 3, 2 and 1 days ago, expiring 57, 58 and 59 days from now.
	if n, _ := e.store.SweepRides(context.Background(), now.Add(57*day+12*time.Hour)); n != 1 {
		t.Fatalf("sweep 57.5 days on removed %d rides, want 1", n)
	}
	r.do("GET", "/api/v1/me", nil, &me)
	if me.Totals.Rides != 4 {
		t.Fatalf("totals changed when rides expired: %+v", me.Totals)
	}
	// Other riders can't see it.
	other := e.rider()
	other.signIn("eve@example.com", "Eve")
	if st := other.do("GET", "/api/v1/me/rides/"+list.Rides[0].ID, nil, nil); st != 404 {
		t.Fatalf("someone else's ride = %d, want 404", st)
	}
	_ = u
}

func TestRideUploadsAreChecked(t *testing.T) {
	small := plans.Free
	small.MaxRideBytes = 1024
	e := newEnv(t, small)
	r := e.rider()
	r.signIn("fo@example.com", "Fo")
	if st, _ := r.uploadRide(ride("a", time.Now(), 5), []byte("not a fit file at all")); st != 400 {
		t.Fatalf("non-FIT = %d, want 400", st)
	}
	if st, _ := r.uploadRide(ride("a", time.Now(), 5), fitFile(4000)); st != 413 {
		t.Fatalf("oversize = %d, want 413", st)
	}
	bad := ride("a", time.Now(), 5)
	bad["movingSeconds"] = 3 * 24 * 3600
	if st, _ := r.uploadRide(bad, fitFile(10)); st != 400 {
		t.Fatalf("3-day ride = %d, want 400", st)
	}
	bad = ride("a", time.Now(), 5)
	bad["id"] = "chosen-by-client"
	if st, _ := r.uploadRide(bad, fitFile(10)); st != 400 {
		t.Fatalf("client-chosen id = %d, want 400", st)
	}
}

func TestFriendsByCode(t *testing.T) {
	e := newEnv(t, plans.Free)
	a, b := e.rider(), e.rider()
	ua, ub := a.signIn("ana@example.com", "Ana"), b.signIn("ben@example.com", "Ben")
	var add struct{ Status string }
	if st := a.do("POST", "/api/v1/me/friends", map[string]string{"friendCode": strings.ToLower(ub.FriendCode)}, &add); st != 200 || add.Status != "requested" {
		t.Fatalf("request = %d %s", st, add.Status)
	}
	var lb struct{ Incoming []store.Friend }
	b.do("GET", "/api/v1/me/friends", nil, &lb)
	if len(lb.Incoming) != 1 || lb.Incoming[0].ID != ua.ID {
		t.Fatalf("Ben's incoming = %+v", lb.Incoming)
	}
	if st := b.do("POST", "/api/v1/me/friends/"+ua.ID+"/accept", nil, nil); st != 200 {
		t.Fatalf("accept = %d", st)
	}
	var la struct{ Friends, Outgoing []store.Friend }
	a.do("GET", "/api/v1/me/friends", nil, &la)
	if len(la.Friends) != 1 || la.Friends[0].Name != "Ben" || len(la.Outgoing) != 0 {
		t.Fatalf("Ana's friends = %+v", la)
	}
	if st := a.do("POST", "/api/v1/me/friends", map[string]string{"friendCode": ua.FriendCode}, nil); st != 400 {
		t.Fatalf("own code = %d, want 400", st)
	}
	if st := b.do("DELETE", "/api/v1/me/friends/"+ua.ID, nil, nil); st != 204 {
		t.Fatalf("remove = %d", st)
	}
	a.do("GET", "/api/v1/me/friends", nil, &la)
	if len(la.Friends) != 0 {
		t.Fatalf("still friends after removal: %+v", la.Friends)
	}
}

func TestDeletingAnAccountRemovesEverything(t *testing.T) {
	e := newEnv(t, plans.Free)
	a, b := e.rider(), e.rider()
	ua, ub := a.signIn("gone@example.com", "Gone"), b.signIn("stay@example.com", "Stay")
	a.uploadRide(ride("x", time.Now().Add(-time.Hour), 5), fitFile(10))
	a.do("POST", "/api/v1/me/friends", map[string]string{"friendCode": ub.FriendCode}, nil)
	if st := a.do("DELETE", "/api/v1/me", map[string]string{"confirmEmail": "nope@example.com"}, nil); st != 400 {
		t.Fatalf("wrong confirmation = %d, want 400", st)
	}
	if st := a.do("DELETE", "/api/v1/me", map[string]string{"confirmEmail": "GONE@example.com"}, nil); st != 204 {
		t.Fatalf("delete = %d", st)
	}
	if st := a.do("GET", "/api/v1/me", nil, nil); st != 401 {
		t.Fatalf("after delete /me = %d, want 401", st)
	}
	if _, err := e.store.UserByID(context.Background(), ua.ID); err == nil {
		t.Fatal("the account is still there")
	}
	var lb struct{ Incoming []store.Friend }
	b.do("GET", "/api/v1/me/friends", nil, &lb)
	if len(lb.Incoming) != 0 {
		t.Fatalf("a deleted rider's request is still showing: %+v", lb.Incoming)
	}
}

// The weekly goal's riding: the last 8 days' rides pedalled on a trainer (or a power meter, or
// outdoors), each with its start and moving time; the keyboard's and older ones aren't in it.
func TestWeekListsTheLastEightDaysPedalled(t *testing.T) {
	e := newEnv(t, plans.Free)
	r := e.rider()
	r.signIn("week@example.com", "Week")
	now := time.Now()
	keyboard := make([]float64, 600)
	for i := range keyboard {
		keyboard[i] = 200
	}
	for _, up := range []struct {
		id     string
		at     time.Time
		stream []byte
	}{{"old", now.Add(-9 * 24 * time.Hour), steadyStream(600)}, {"trainer", now.Add(-2 * 24 * time.Hour), steadyStream(600)},
		{"keys", now.Add(-time.Hour), streamOf(keyboard, "", 'k', 260)}, {"today", now.Add(-30 * time.Minute), steadyStream(600)}} {
		if st, out := r.uploadRideStream(ride(up.id, up.at, 5), fitFile(20), up.stream); st != 200 {
			t.Fatalf("upload %s: %d %v", up.id, st, out)
		}
	}
	var me struct{ Week []store.Ridden }
	r.do("GET", "/api/v1/me", nil, &me)
	if len(me.Week) != 2 || me.Week[0].At != now.Add(-2*24*time.Hour).UnixMilli() || me.Week[1].At != now.Add(-30*time.Minute).UnixMilli() || me.Week[0].S != 1800 {
		t.Fatalf("week %+v", me.Week)
	}
	// The session (each page's first call) carries it too.
	var session struct{ Week []store.Ridden }
	r.do("GET", "/api/v1/session", nil, &session)
	if len(session.Week) != 2 {
		t.Fatalf("session week %+v", session.Week)
	}
}

// A streak runs in the rider's own weeks (Monday to Sunday where they are, as their weekly goal):
// a New York rider's Tuesday ride and the next week's Sunday 20:30 ride (Monday 00:30 UTC, two UTC
// weeks on) are two weeks running, and the streak stands now.
func TestAStreakRunsInTheRidersOwnWeeks(t *testing.T) {
	e := newEnv(t, plans.Free)
	r := e.rider()
	r.signIn("ny@example.com", "Nia")
	ny := time.FixedZone("New York", -4*3600)
	local := time.Now().In(ny)
	monday := time.Date(local.Year(), local.Month(), local.Day(), 0, 0, 0, 0, ny).AddDate(0, 0, -((int(local.Weekday()) + 6) % 7))
	for i, at := range []time.Time{monday.AddDate(0, 0, -13).Add(12 * time.Hour), monday.AddDate(0, 0, -1).Add(20*time.Hour + 30*time.Minute)} {
		ride := ride(fmt.Sprintf("ny%d", i), at, 20)
		ride["tzOffsetMin"] = -240
		if st, out := r.uploadRideStream(ride, fitFile(20), steadyStream(600)); st != 200 {
			t.Fatalf("upload %d: %d %v", i, st, out)
		}
	}
	var me struct {
		Progress struct{ StreakWeeks, BestStreak int64 }
	}
	r.do("GET", "/api/v1/me", nil, &me)
	if me.Progress.StreakWeeks != 2 || me.Progress.BestStreak != 2 {
		t.Fatalf("progress %+v", me.Progress)
	}
	// An offset no place has is refused.
	bad := ride("ny-bad", monday.Add(-time.Hour), 5)
	bad["tzOffsetMin"] = 2000
	if st, _ := r.uploadRideStream(bad, fitFile(20), nil); st != 400 {
		t.Fatalf("an offset of 2000 min = %d", st)
	}
}

func TestProgressCountsClimbingAndWeeklyStreaks(t *testing.T) {
	e := newEnv(t, plans.Free)
	r := e.rider()
	r.signIn("pro@example.com", "Pro")
	// Three rides in consecutive weeks (mid-week), then two in the same week: a 3-week streak. The
	// weeks are the three before this one, Wednesday noon UTC, whatever the hour the test runs.
	monday := time.Unix((progress.Week(time.Now())*7-3)*86400, 0).UTC()
	base := monday.Add(-3*7*24*time.Hour + 2*24*time.Hour + 12*time.Hour)
	for i, at := range []time.Time{base, base.Add(7 * 24 * time.Hour), base.Add(14 * 24 * time.Hour), base.Add(14*24*time.Hour + time.Hour)} {
		ride := ride(fmt.Sprintf("w%d", i), at, 30)
		ride["climbMeters"] = 900
		if st, out := r.uploadRideStream(ride, fitFile(20), steadyStream(600)); st != 200 {
			t.Fatalf("upload %d: %d %v", i, st, out)
		}
	}
	var me struct {
		Progress struct {
			XP, LevelXP, NextLevelXP int64
			Level                    int
			StreakWeeks, BestStreak  int64
			Badges                   []struct {
				ID     string
				Earned bool
			}
		}
	}
	r.do("GET", "/api/v1/me", nil, &me)
	p := me.Progress
	if p.XP != 4*300+4*900 || p.Level < 2 || p.StreakWeeks != 3 || p.BestStreak != 3 {
		t.Fatalf("progress %+v", p)
	}
	earned := 0
	for _, b := range p.Badges {
		if b.Earned {
			earned++
		}
	}
	if earned < 3 {
		t.Fatalf("badges earned %d: %+v", earned, p.Badges)
	}
}

// The session check never fails a guest: no user, 200; signed in, the same as /me.
func TestSessionForGuestsAndRiders(t *testing.T) {
	e := newEnv(t, plans.Free)
	r := e.rider()
	var out struct {
		User *struct{ Name string } `json:"user"`
	}
	if st := r.do("GET", "/api/v1/session", nil, &out); st != 200 || out.User != nil {
		t.Fatalf("guest session = %d %+v", st, out.User)
	}
	r.signIn("ana@example.com", "Ana")
	if st := r.do("GET", "/api/v1/session", nil, &out); st != 200 || out.User == nil || out.User.Name != "Ana" {
		t.Fatalf("signed-in session = %d %+v", st, out.User)
	}
}

// Wrong codes count per email across new codes: asking for code after code doesn't buy more tries.
func TestWrongCodesCountAcrossNewCodes(t *testing.T) {
	was := codeFailsPerHour
	codeFailsPerHour = 4
	defer func() { codeFailsPerHour = was }()
	e := newEnv(t, plans.Free)
	r := e.rider()
	var start struct{ DevCode string }
	r.do("POST", "/api/v1/auth/email/start", map[string]string{"email": "cy@example.com"}, &start)
	wrong := "000000"
	if start.DevCode == wrong {
		wrong = "111111"
	}
	for i := range 4 {
		if st := r.do("POST", "/api/v1/auth/email/verify", map[string]string{"email": "cy@example.com", "code": wrong}, nil); st != 400 {
			t.Fatalf("try %d: %d", i, st)
		}
	}
	// A new code, the right one: still refused for the hour.
	r.do("POST", "/api/v1/auth/email/start", map[string]string{"email": "cy@example.com"}, &start)
	var out struct{ Error struct{ Code string } }
	if st := r.do("POST", "/api/v1/auth/email/verify", map[string]string{"email": "cy@example.com", "code": start.DevCode}, &out); st != 429 || out.Error.Code != "too_many_tries" {
		t.Fatalf("a fresh right code after 4 wrong: %d %s", st, out.Error.Code)
	}
	// Another email isn't touched.
	var other struct{ DevCode string }
	r.do("POST", "/api/v1/auth/email/start", map[string]string{"email": "di@example.com"}, &other)
	if st := r.do("POST", "/api/v1/auth/email/verify", map[string]string{"email": "di@example.com", "code": other.DevCode, "name": "Di"}, nil); st != 200 {
		t.Fatalf("another email: %d", st)
	}
}

// A declined friend request can't be sent again and again: the next waits unseen by the one who
// declined (the sender still sees it asked), until they ask back, which makes them friends.
func TestADeclinedRequestIsNotSeenAgain(t *testing.T) {
	e := newEnv(t, plans.Free)
	a, b := e.rider(), e.rider()
	ua, ub := a.signIn("ann@example.com", "Ann"), b.signIn("bea@example.com", "Bea")
	type list struct{ Friends, Incoming, Outgoing []store.Friend }
	if st := a.do("POST", "/api/v1/me/friends", map[string]string{"friendCode": ub.FriendCode}, nil); st != 200 {
		t.Fatalf("request → %d", st)
	}
	if st := b.do("DELETE", "/api/v1/me/friends/"+ua.ID, nil, nil); st != 204 {
		t.Fatalf("decline → %d", st)
	}
	if st := a.do("POST", "/api/v1/me/friends", map[string]string{"friendCode": ub.FriendCode}, nil); st != 200 {
		t.Fatalf("again → %d", st)
	}
	var lb, la list
	b.do("GET", "/api/v1/me/friends", nil, &lb)
	a.do("GET", "/api/v1/me/friends", nil, &la)
	if len(lb.Incoming) != 0 || len(la.Outgoing) != 1 {
		t.Fatalf("after a decline: Bea sees %d incoming, Ann %d outgoing", len(lb.Incoming), len(la.Outgoing))
	}
	// Bea asks Ann after all: friends.
	if st := b.do("POST", "/api/v1/me/friends", map[string]string{"friendCode": ua.FriendCode}, nil); st != 200 {
		t.Fatalf("ask back → %d", st)
	}
	b.do("GET", "/api/v1/me/friends", nil, &lb)
	if len(lb.Friends) != 1 {
		t.Fatalf("asked back: %+v", lb)
	}
}

// An address gets a day's codes at most, however slowly they're asked for: the sign-in form can't be
// used to fill someone's inbox.
func TestCodesPerAddressPerDay(t *testing.T) {
	was := codesSentPerDay
	codesSentPerDay = 2
	defer func() { codesSentPerDay = was }()
	e := newEnv(t, plans.Free)
	r := e.rider()
	for i := range 2 {
		if st := r.do("POST", "/api/v1/auth/email/start", map[string]string{"email": "dee@example.com"}, nil); st != 200 {
			t.Fatalf("code %d: %d", i+1, st)
		}
	}
	var out struct{ Error struct{ Message string } }
	if st := r.do("POST", "/api/v1/auth/email/start", map[string]string{"email": "dee@example.com"}, &out); st != 429 || !strings.Contains(out.Error.Message, "today") {
		t.Fatalf("a third code the same day: %d %q", st, out.Error.Message)
	}
	if st := r.do("POST", "/api/v1/auth/email/start", map[string]string{"email": "eve@example.com"}, nil); st != 200 {
		t.Fatalf("another address: %d", st)
	}
}
