package api

// The connected-apps pipeline (Strava, intervals.icu) end to end: fakes that keep state the way the
// real apps do (Strava makes the activity whether or not anyone asks; a second copy of the same
// file is "duplicate of activity N"), driven through the real API and the real Uploader.

import (
	"context"
	"crypto/sha256"
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"net/url"
	"path/filepath"
	"strings"
	"sync"
	"testing"
	"time"

	"openpack/backend/internal/auth"
	"openpack/backend/internal/connect"
	"openpack/backend/internal/mail"
	"openpack/backend/internal/plans"
	"openpack/backend/internal/store"
)

type pipeUp struct {
	polls    int
	activity int
	err      string
}

type pipeApps struct {
	mu sync.Mutex
	// Strava
	clock          time.Time // Strava's clock for token expiry (zero: real time)
	tokenExpiresAt int64     // expires_at of the code exchange (0: already expired)
	tokens         map[string]int64
	refreshGate    chan struct{}
	refreshStarted chan struct{}
	refreshStatus  int // non-zero: the refresh is answered with this (a revoked app)
	refreshes      int
	deauths        int
	posts          []string // external_id + " " + bearer
	ups            map[int]*pipeUp
	nextUp         int
	madeFrom       map[[32]byte]int // file hash -> activity id
	nextAct        int
	processPolls   int    // polls an upload reads "still processing" before its outcome
	laterError     string // the outcome is this error instead of an activity
	pollStatus     int    // non-zero: polls answered with this status
	postDelay      time.Duration
	onPoll         func()
	onAccepted     func(n int) // after the n-th accepted upload's outcome is reported
	reported       int
	// intervals.icu
	ivActs   []string
	ivFail   int
	ivDelay  time.Duration
	ivEvents map[string]bool // nil: any paired event exists
	ivPosts  []time.Time
	stPosts  []time.Time
}

func newPipeApps() *pipeApps {
	return &pipeApps{tokens: map[string]int64{}, ups: map[int]*pipeUp{}, madeFrom: map[[32]byte]int{}, nextUp: 1000, nextAct: 5000}
}

func (f *pipeApps) now() time.Time {
	if f.clock.IsZero() {
		return time.Now()
	}
	return f.clock
}

func (f *pipeApps) handler() http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch {
		case r.URL.Path == "/oauth/token":
			r.ParseForm()
			switch {
			case r.Form.Get("grant_type") == "authorization_code" && r.Form.Get("code") == "good":
				f.mu.Lock()
				exp := f.tokenExpiresAt
				if exp == 0 {
					exp = 1
				}
				f.tokens["a1"] = exp
				f.mu.Unlock()
				fmt.Fprintf(w, `{"access_token":"a1","refresh_token":"r1","expires_at":%d,"athlete":{"id":7,"firstname":"Ana","lastname":"R"}}`, exp)
			case r.Form.Get("grant_type") == "refresh_token":
				f.mu.Lock()
				gate, started, status := f.refreshGate, f.refreshStarted, f.refreshStatus
				f.refreshes++
				f.mu.Unlock()
				if started != nil {
					started <- struct{}{}
				}
				if gate != nil {
					<-gate
				}
				if status != 0 {
					w.WriteHeader(status)
					w.Write([]byte(`{"message":"Bad Request","errors":[{"resource":"RefreshToken","field":"refresh_token","code":"invalid"}]}`))
					return
				}
				f.mu.Lock()
				f.tokens["a2"] = 9999999999
				f.mu.Unlock()
				w.Write([]byte(`{"access_token":"a2","refresh_token":"r2","expires_at":9999999999}`))
			default:
				w.WriteHeader(400)
			}
		case r.URL.Path == "/oauth/deauthorize":
			f.mu.Lock()
			f.deauths++
			f.mu.Unlock()
			w.Write([]byte(`{}`))
		case r.Method == "POST" && r.URL.Path == "/api/v3/uploads":
			bearer := strings.TrimPrefix(r.Header.Get("Authorization"), "Bearer ")
			f.mu.Lock()
			exp, ok := f.tokens[bearer]
			if !ok || exp <= f.now().Unix() {
				f.mu.Unlock()
				w.WriteHeader(401)
				w.Write([]byte(`{"message":"Authorization Error","errors":[{"resource":"Athlete","field":"access_token","code":"invalid"}]}`))
				return
			}
			file, _, err := r.FormFile("file")
			if err != nil {
				f.mu.Unlock()
				w.WriteHeader(400)
				return
			}
			b, _ := io.ReadAll(file)
			// Accepted: Strava makes the activity (or finds the duplicate) whoever polls.
			f.posts = append(f.posts, r.FormValue("external_id")+" "+bearer)
			f.stPosts = append(f.stPosts, time.Now())
			f.nextUp++
			id := f.nextUp
			up := &pipeUp{}
			h := sha256.Sum256(b)
			switch {
			case f.madeFrom[h] != 0:
				up.err = fmt.Sprintf("ride.fit duplicate of activity %d", f.madeFrom[h])
			case f.laterError != "":
				up.err = f.laterError
			default:
				f.nextAct++
				up.activity = f.nextAct
				f.madeFrom[h] = f.nextAct
			}
			f.ups[id] = up
			delay := f.postDelay
			f.mu.Unlock()
			time.Sleep(delay)
			w.WriteHeader(201)
			fmt.Fprintf(w, `{"id":%d,"id_str":"%d","external_id":"x","error":null,"status":"Your activity is still being processed.","activity_id":null}`, id, id)
		case r.Method == "GET" && strings.HasPrefix(r.URL.Path, "/api/v3/uploads/"):
			var id int
			fmt.Sscan(strings.TrimPrefix(r.URL.Path, "/api/v3/uploads/"), &id)
			f.mu.Lock()
			hook, status := f.onPoll, f.pollStatus
			up := f.ups[id]
			f.mu.Unlock()
			if hook != nil {
				hook()
			}
			if status != 0 {
				w.WriteHeader(status)
				return
			}
			f.mu.Lock()
			up.polls++
			if up.polls < f.processPolls {
				f.mu.Unlock()
				fmt.Fprintf(w, `{"id":%d,"id_str":"%d","error":null,"status":"Your activity is still being processed.","activity_id":null}`, id, id)
				return
			}
			f.reported++
			n, after := f.reported, f.onAccepted
			f.mu.Unlock()
			if after != nil {
				after(n)
			}
			if up.err != "" {
				fmt.Fprintf(w, `{"id":%d,"id_str":"%d","error":%q,"status":"There was an error processing your activity.","activity_id":null}`, id, id, up.err)
				return
			}
			fmt.Fprintf(w, `{"id":%d,"id_str":"%d","error":null,"status":"Your activity is ready.","activity_id":%d}`, id, id, up.activity)
		case r.Method == "POST" && strings.HasSuffix(r.URL.Path, "/activities"):
			f.mu.Lock()
			fail, delay, events := f.ivFail, f.ivDelay, f.ivEvents
			f.ivPosts = append(f.ivPosts, time.Now())
			paired := r.URL.Query().Get("paired_event_id")
			if fail != 0 {
				f.mu.Unlock()
				w.WriteHeader(fail)
				return
			}
			if paired != "" && events != nil && !events[paired] {
				f.mu.Unlock()
				w.WriteHeader(404)
				w.Write([]byte(`{"status":404,"error":"Event not found"}`))
				return
			}
			f.ivActs = append(f.ivActs, "act@"+paired)
			n := len(f.ivActs)
			f.mu.Unlock()
			time.Sleep(delay)
			fmt.Fprintf(w, `{"id":"i%d"}`, n)
		case r.Method == "GET" && strings.HasPrefix(r.URL.Path, "/api/v1/athlete/"):
			w.Write([]byte(`{"id":"i42","name":"Ana Rider"}`))
		default:
			w.WriteHeader(404)
		}
	})
}

type pipeOpts struct{ stravaTimeout, ivTimeout time.Duration }

func pipeEnv(t *testing.T, f *pipeApps, o pipeOpts) (*env, connect.Uploader) {
	t.Helper()
	apps := httptest.NewServer(f.handler())
	t.Cleanup(apps.Close)
	db, err := store.Open(context.Background(), filepath.Join(t.TempDir(), "t.db"))
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { db.Close() })
	keyed, sealer := auth.NewKeyed([]byte(strings.Repeat("k", 32))), connect.NewSealer([]byte(strings.Repeat("k", 32)))
	intervals := connect.Intervals{Base: apps.URL}
	if o.ivTimeout > 0 {
		intervals.Client = &http.Client{Timeout: o.ivTimeout}
	}
	strava := connect.Strava{ClientID: "cid", ClientSecret: "cs", AuthBase: apps.URL, APIBase: apps.URL, PollEvery: time.Millisecond}
	if o.stravaTimeout > 0 {
		strava.Client = &http.Client{Timeout: o.stravaTimeout}
	}
	srv := httptest.NewServer(New(Options{Store: db, Keyed: keyed, Mailer: mail.Log{}, Dev: true, Origins: []string{"http://localhost:3000"}, Free: plans.Free, Sealer: sealer, Intervals: intervals, Strava: strava}).Handler())
	t.Cleanup(srv.Close)
	return &env{t: t, srv: srv, store: db, keyed: keyed}, connect.Uploader{Store: db, Sealer: sealer, Intervals: intervals, Strava: strava}
}

func pipeConnectStrava(t *testing.T, e *env, r *rider) {
	t.Helper()
	noFollow := &http.Client{Jar: r.c.Jar, CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse }}
	res, err := noFollow.Get(e.srv.URL + "/api/v1/connect/strava/start")
	if err != nil || res.StatusCode != 302 {
		t.Fatalf("start = %v %v", res, err)
	}
	loc, _ := url.Parse(res.Header.Get("Location"))
	res, _ = noFollow.Get(e.srv.URL + "/api/v1/connect/strava/callback?code=good&scope=read,activity:write&state=" + url.QueryEscape(loc.Query().Get("state")))
	if !strings.HasSuffix(res.Header.Get("Location"), "/?connected=strava") {
		t.Fatalf("callback went to %s", res.Header.Get("Location"))
	}
}

func pipeConnectIntervals(t *testing.T, r *rider) {
	t.Helper()
	if st := r.do("PUT", "/api/v1/me/connections/intervals", map[string]string{"athleteId": "i42", "apiKey": "secret-key-123"}, nil); st != 200 {
		t.Fatalf("intervals connect = %d", st)
	}
}

// pipeStatus: what "Your rides" shows for each ride (route name -> statuses).
func pipeStatus(r *rider) map[string][]store.UploadStatus {
	var list struct {
		Rides   []store.Ride
		Uploads map[string][]store.UploadStatus
	}
	r.do("GET", "/api/v1/me/rides?limit=100", nil, &list)
	out := map[string][]store.UploadStatus{}
	for _, ride := range list.Rides {
		out[ride.ClientID] = list.Uploads[ride.ID]
	}
	return out
}

func pipeAppState(r *rider) map[string]appState {
	var apps struct{ Apps map[string]appState }
	r.do("GET", "/api/v1/me/connections", nil, &apps)
	return apps.Apps
}

// A deploy (SIGTERM) while Strava processed the upload: the row stayed pending, the next process
// sent the file again and Strava's "duplicate of activity N" showed "Strava · failed" for a ride on it.
func TestARestartMidUploadAsksStravaAgainNotSendsTwice(t *testing.T) {
	f := newPipeApps()
	f.processPolls = 3
	e, up := pipeEnv(t, f, pipeOpts{})
	r := e.rider()
	r.signIn("ana@example.com", "Ana")
	pipeConnectStrava(t, e, r)
	if st, out := r.uploadRideFinal(ride("s1", time.Now().Add(-time.Hour), 20), fitFile(100)); st != 200 || out["uploadsQueued"] != float64(1) {
		t.Fatalf("final save %d %v", st, out)
	}
	ctx, cancel := context.WithCancel(context.Background())
	f.onPoll = cancel
	up.SendDue(ctx, time.Now())
	f.onPoll = nil
	if got := pipeStatus(r)["s1"]; got[0].Status != "pending" {
		t.Fatalf("after the stop: %+v, want pending", got)
	}
	up.SendDue(context.Background(), time.Now().Add(2*time.Minute)) // the next process's tick
	if got := pipeStatus(r)["s1"]; len(f.posts) != 1 || got[0].Status != "done" || got[0].ExternalID != "5001" {
		t.Errorf("want one POST and done as activity 5001; got %d POSTs and %+v", len(f.posts), got)
	}
}

// Strava still processing after the asks (or the asks refused): shown "Strava ✓" with the upload's
// id, and a refusal after that was never seen. Now asked again later, by the upload's id.
func TestAnUploadStravaStillProcessesIsAskedAgainNotShownDone(t *testing.T) {
	for _, c := range []struct {
		name         string
		processPolls int
		pollStatus   int
	}{{"slow processing", 15, 0}, {"asks rate-limited", 1, 429}} {
		t.Run(c.name, func(t *testing.T) {
			f := newPipeApps()
			f.processPolls, f.pollStatus, f.laterError = c.processPolls, c.pollStatus, "Improperly formatted data."
			e, up := pipeEnv(t, f, pipeOpts{})
			r := e.rider()
			r.signIn("ana@example.com", "Ana")
			pipeConnectStrava(t, e, r)
			r.uploadRideFinal(ride("s1", time.Now().Add(-time.Hour), 20), fitFile(100))
			up.SendDue(context.Background(), time.Now())
			if got := pipeStatus(r)["s1"][0]; got.Status != "pending" {
				t.Fatalf("while Strava processes: %+v, want pending", got)
			}
			f.mu.Lock()
			f.pollStatus = 0
			f.mu.Unlock()
			up.SendDue(context.Background(), time.Now().Add(2*time.Minute))
			got := pipeStatus(r)["s1"][0]
			if len(f.posts) != 1 || got.Status != "failed" || !strings.Contains(got.Error, "Improperly formatted data.") {
				t.Errorf("want Strava's refusal after one POST; got %d POSTs and %+v", len(f.posts), got)
			}
		})
	}
}

// The rider disconnected Strava while the worker refreshed its token: the refreshed token was
// written back (an insert-or-update), Strava came back connected and was sent the ride.
func TestDisconnectingDuringARefreshStaysDisconnected(t *testing.T) {
	f := newPipeApps()
	f.refreshGate, f.refreshStarted = make(chan struct{}), make(chan struct{}, 1)
	e, up := pipeEnv(t, f, pipeOpts{})
	r := e.rider()
	r.signIn("ana@example.com", "Ana")
	pipeConnectStrava(t, e, r) // its token has expired: the upload refreshes it
	r.uploadRideFinal(ride("s1", time.Now().Add(-time.Hour), 20), fitFile(100))
	done := make(chan struct{})
	go func() { up.SendDue(context.Background(), time.Now()); close(done) }()
	<-f.refreshStarted
	if st := r.do("DELETE", "/api/v1/me/connections/strava", nil, nil); st != 204 {
		t.Fatalf("disconnect = %d", st)
	}
	close(f.refreshGate)
	<-done
	if after := pipeAppState(r)["strava"]; after.Connected || len(f.posts) != 0 {
		t.Errorf("disconnected Strava came back (connected=%v) and got %d upload(s)", after.Connected, len(f.posts))
	}
}

// A ride queued while measured, then carried on on the keyboard before it was sent (its first try
// failed): it went anyway.
func TestARideNoLongerMeasuredIsNotSent(t *testing.T) {
	f := newPipeApps()
	f.ivFail = 503
	e, up := pipeEnv(t, f, pipeOpts{})
	r := e.rider()
	r.signIn("ana@example.com", "Ana")
	pipeConnectIntervals(t, r)
	flat := make([]float64, 600)
	for i := range flat {
		flat[i] = 250
	}
	at := time.Now().Add(-time.Hour)
	if st, out := r.uploadRideFinalStream(ride("s1", at, 20), fitFile(100), powerStream(flat, "")); st != 200 || out["uploadsQueued"] != float64(1) {
		t.Fatalf("final %d %v", st, out)
	}
	now := time.Now()
	up.SendDue(context.Background(), now) // intervals.icu 503: again in a minute
	kb := mixStreams(t, powerStream(flat, ""), streamOf(flat, "", 'k', 260), 300)
	if st, out := r.uploadRideStream(ride("s1", at, 25), fitFile(120), kb); st != 200 {
		t.Fatalf("carry on %d %v", st, out)
	}
	f.ivFail = 0
	up.SendDue(context.Background(), now.Add(2*time.Minute))
	if got := pipeStatus(r)["s1"]; len(f.ivActs) != 0 || got[0].Status != "failed" || !strings.Contains(got[0].Error, "no longer a measured ride") {
		t.Errorf("a ride now half on the keyboard: intervals.icu got %v, status %+v", f.ivActs, got)
	}
}

// Disconnecting Strava, or deleting the account, deleted our tokens only: openpack stayed among the
// rider's authorised Strava apps, able to upload.
func TestDisconnectAndDeleteTakeOpenpackOffStrava(t *testing.T) {
	f := newPipeApps()
	e, _ := pipeEnv(t, f, pipeOpts{})
	r := e.rider()
	r.signIn("ana@example.com", "Ana")
	pipeConnectStrava(t, e, r)
	if st := r.do("DELETE", "/api/v1/me/connections/strava", nil, nil); st != 204 {
		t.Fatalf("disconnect = %d", st)
	}
	b := e.rider()
	b.signIn("ben@example.com", "Ben")
	pipeConnectStrava(t, e, b)
	if st := b.do("DELETE", "/api/v1/me", map[string]string{"confirmEmail": "ben@example.com"}, nil); st != 204 {
		t.Fatalf("delete account = %d", st)
	}
	if f.deauths != 2 {
		t.Errorf("Strava told %d times for a disconnect and an account deleted, want 2", f.deauths)
	}
}

// A deploy (SIGTERM) mid-batch: each upload after the one under way was charged a try ("context
// canceled"), its 12th marked failed, though nothing was sent.
func TestAStopMidBatchLeavesTheRestUncharged(t *testing.T) {
	f := newPipeApps()
	f.processPolls = 3
	e, up := pipeEnv(t, f, pipeOpts{})
	r := e.rider()
	r.signIn("ana@example.com", "Ana")
	pipeConnectStrava(t, e, r)
	r.uploadRideFinal(ride("s1", time.Now().Add(-2*time.Hour), 20), fitFile(100))
	r.uploadRideFinal(ride("s2", time.Now().Add(-time.Hour), 21), fitFile(101))
	ctx, cancel := context.WithCancel(context.Background())
	f.onPoll = cancel // the stop, while Strava processes the first
	up.SendDue(ctx, time.Now())
	f.onPoll = nil
	if got := pipeStatus(r); len(f.posts) != 1 || got["s2"][0].Status != "pending" || got["s2"][0].Error != "" {
		t.Errorf("the second ride after the stop: %+v (%d POSTs), want pending, untried", got["s2"], len(f.posts))
	}
}

// Strava refusing to say how an upload went (404: no such upload; 401: openpack taken off the
// rider's Strava) read as still processing, and was asked again for 7 hours.
func TestAnUploadStravaRefusesToTellOfFails(t *testing.T) {
	for _, status := range []int{404, 401} {
		f := newPipeApps()
		f.processPolls = 1000
		e, up := pipeEnv(t, f, pipeOpts{})
		r := e.rider()
		r.signIn("ana@example.com", "Ana")
		pipeConnectStrava(t, e, r)
		r.uploadRideFinal(ride("s1", time.Now().Add(-time.Hour), 20), fitFile(100))
		up.SendDue(context.Background(), time.Now())
		f.mu.Lock()
		f.pollStatus = status
		f.mu.Unlock()
		up.SendDue(context.Background(), time.Now().Add(2*time.Minute))
		if got := pipeStatus(r)["s1"][0]; got.Status != "failed" || !strings.Contains(got.Error, fmt.Sprint(status)) || len(f.posts) != 1 {
			t.Errorf("poll answered %d: %+v after %d POSTs, want failed with the answer", status, got, len(f.posts))
		}
	}
}
