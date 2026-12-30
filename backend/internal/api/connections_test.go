package api

import (
	"bytes"
	"compress/gzip"
	"context"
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
	"openpack/backend/internal/connect"
	"openpack/backend/internal/mail"
	"openpack/backend/internal/plans"
	"openpack/backend/internal/store"
)

// fakeApps plays intervals.icu and Strava: it checks credentials and records what arrives.
type fakeApps struct {
	intervalsKey string
	uploads      []string // "intervals:<bytes>", "strava:<bytes>"
	fail         int      // status to answer uploads with, 0 = accept
	stravaError  string   // what Strava says once it processed an upload ("" = made activity 5555)
}

func (f *fakeApps) server() *httptest.Server {
	return httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch {
		case r.Method == "GET" && strings.HasSuffix(r.URL.Path, "/events"):
			q := r.URL.Query()
			if u, p, ok := r.BasicAuth(); !ok || u != "API_KEY" || p != f.intervalsKey || q.Get("category") != "WORKOUT" || q.Get("ext") != "zwo" || q.Get("newest") < q.Get("oldest") {
				w.WriteHeader(400)
				return
			}
			zwo := base64.StdEncoding.EncodeToString([]byte(`<workout_file><name>Sweet spot 3x10</name><workout><SteadyState Duration="600" Power="0.9"/></workout></workout_file>`))
			later := ""
			if q.Get("newest") != q.Get("oldest") {
				later = `,{"id":4322,"name":"Threshold 2x20","start_date_local":"` + q.Get("newest") + `T00:00:00","workout_filename":"Threshold.zwo","workout_file_base64":"` + zwo + `"}`
			}
			w.Write([]byte(`[{"id":4321,"name":"Sweet spot 3x10","start_date_local":"` + q.Get("oldest") + `T00:00:00","workout_filename":"Sweet_spot.zwo","workout_file_base64":"` + zwo + `"},{"id":77,"name":"A note, not a workout","workout_file_base64":""}` + later + `]`))
		case r.Method == "GET" && strings.HasPrefix(r.URL.Path, "/api/v1/athlete/"):
			if u, p, ok := r.BasicAuth(); !ok || u != "API_KEY" || p != f.intervalsKey {
				w.WriteHeader(401)
				return
			}
			w.Write([]byte(`{"id":"i42","name":"Ana Rider"}`))
		case r.Method == "GET" && r.URL.Path == "/api/v3/uploads/987":
			// Strava's processing done: the activity, or its refusal.
			if f.stravaError != "" {
				w.Write([]byte(`{"id":987,"id_str":"987","error":"` + f.stravaError + `","activity_id":null}`))
				return
			}
			w.Write([]byte(`{"id":987,"id_str":"987","error":null,"activity_id":5555}`))
		case r.Method == "POST" && strings.HasSuffix(r.URL.Path, "/activities"), r.Method == "POST" && r.URL.Path == "/api/v3/uploads":
			if f.fail != 0 {
				w.WriteHeader(f.fail)
				return
			}
			file, _, err := r.FormFile("file")
			if err != nil {
				w.WriteHeader(400)
				return
			}
			b, _ := io.ReadAll(file)
			app := "intervals"
			if strings.HasPrefix(r.URL.Path, "/api/v3") {
				app = "strava:" + r.FormValue("data_type") + ":" + r.Header.Get("Authorization")
			}
			paired := ""
			if id := r.URL.Query().Get("paired_event_id"); id != "" {
				paired = "@" + id
			}
			f.uploads = append(f.uploads, app+":"+string(rune('0'+len(b)%10))+paired)
			w.Write([]byte(`{"id":987}`))
		case r.URL.Path == "/oauth/token":
			r.ParseForm()
			if r.Form.Get("grant_type") == "authorization_code" && r.Form.Get("code") == "good" {
				w.Write([]byte(`{"access_token":"a1","refresh_token":"r1","expires_at":1,"athlete":{"id":7,"firstname":"Ana","lastname":"R"}}`))
				return
			}
			if r.Form.Get("grant_type") == "refresh_token" && r.Form.Get("refresh_token") == "r1" {
				w.Write([]byte(`{"access_token":"a2","refresh_token":"r2","expires_at":9999999999}`))
				return
			}
			w.WriteHeader(400)
		default:
			w.WriteHeader(404)
		}
	}))
}

func appsEnv(t *testing.T, f *fakeApps) (*env, connect.Uploader) {
	t.Helper()
	apps := f.server()
	t.Cleanup(apps.Close)
	db, err := store.Open(context.Background(), filepath.Join(t.TempDir(), "t.db"))
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { db.Close() })
	keyed, sealer := auth.NewKeyed([]byte(strings.Repeat("k", 32))), connect.NewSealer([]byte(strings.Repeat("k", 32)))
	intervals := connect.Intervals{Base: apps.URL}
	strava := connect.Strava{ClientID: "cid", ClientSecret: "cs", AuthBase: apps.URL, APIBase: apps.URL, PollEvery: time.Millisecond}
	srv := httptest.NewServer(New(Options{Store: db, Keyed: keyed, Mailer: mail.Log{}, Dev: true, Origins: []string{"http://localhost:3000"}, Free: plans.Free, Sealer: sealer, Intervals: intervals, Strava: strava}).Handler())
	t.Cleanup(srv.Close)
	return &env{t: t, srv: srv, store: db, keyed: keyed}, connect.Uploader{Store: db, Sealer: sealer, Intervals: intervals, Strava: strava}
}

func TestFinishedRidesGoToIntervalsOnce(t *testing.T) {
	f := &fakeApps{intervalsKey: "secret-key-123"}
	e, up := appsEnv(t, f)
	r := e.rider()
	r.signIn("ana@example.com", "Ana")
	if st := r.do("PUT", "/api/v1/me/connections/intervals", map[string]string{"athleteId": "i42", "apiKey": "wrong-key-000"}, nil); st != 400 {
		t.Fatalf("wrong key = %d, want 400", st)
	}
	var ok struct{ Account string }
	if st := r.do("PUT", "/api/v1/me/connections/intervals", map[string]string{"athleteId": "i42", "apiKey": "secret-key-123"}, &ok); st != 200 || ok.Account != "Ana Rider" {
		t.Fatalf("connect = %d %+v", st, ok)
	}
	// Saving mid-ride sends nothing; the finished ride goes once, even when saved again.
	r.uploadRide(ride("c1", time.Now().Add(-time.Hour), 20), fitFile(100))
	up.SendDue(context.Background(), time.Now())
	if len(f.uploads) != 0 {
		t.Fatalf("a ride still going was uploaded: %v", f.uploads)
	}
	for i := 0; i < 2; i++ {
		st, out := r.uploadRideFinal(ride("c1", time.Now().Add(-time.Hour), 21), fitFile(100))
		if st != 200 {
			t.Fatalf("final save = %d %v", st, out)
		}
	}
	up.SendDue(context.Background(), time.Now())
	up.SendDue(context.Background(), time.Now())
	if len(f.uploads) != 1 || !strings.HasPrefix(f.uploads[0], "intervals") {
		t.Fatalf("uploads = %v, want one to intervals", f.uploads)
	}
	var list struct {
		Rides   []store.Ride
		Uploads map[string][]store.UploadStatus
	}
	r.do("GET", "/api/v1/me/rides", nil, &list)
	if st := list.Uploads[list.Rides[0].ID]; len(st) != 1 || st[0].Status != "done" || st[0].ExternalID != "987" {
		t.Fatalf("upload status = %+v", st)
	}
}

// Keyboard riding is play (the owner, 2026-10-04): a finished ride goes to the rider's apps only
// when 90 % of its pedalled seconds were on a trainer or power meter; nor does it earn badges
// (its kilometres still count, and its XP).
func TestKeyboardRidesStayInTheAccount(t *testing.T) {
	f := &fakeApps{intervalsKey: "secret-key-123"}
	e, up := appsEnv(t, f)
	r := e.rider()
	r.signIn("kb@example.com", "Kay")
	r.do("PUT", "/api/v1/me/connections/intervals", map[string]string{"athleteId": "i42", "apiKey": "secret-key-123"}, nil)
	flat := make([]float64, 600)
	for i := range flat {
		flat[i] = 250
	}
	mixed := powerStream(flat, "")
	// 85 % on the trainer, the last 90 s on the keyboard: not measured.
	kb := streamOf(flat, "", 'k', 260)
	mixed = mixStreams(t, mixed, kb, 510)
	for id, stream := range map[string][]byte{"keys": streamOf(flat, "", 'k', 260), "mixed": mixed, "none": nil} {
		if st, out := r.uploadRideFinalStream(ride(id, time.Now().Add(-time.Hour), 120), fitFile(30), stream); st != 200 || out["uploadsQueued"] != float64(0) {
			t.Fatalf("%s: %d %v", id, st, out)
		}
	}
	up.SendDue(context.Background(), time.Now())
	var me struct {
		Totals   store.Totals
		Progress struct {
			XP     int64
			Badges []struct {
				ID     string
				Earned bool
			}
		}
	}
	r.do("GET", "/api/v1/me", nil, &me)
	for _, b := range me.Progress.Badges {
		if b.Earned {
			t.Fatalf("badge %s earned on the keyboard", b.ID)
		}
	}
	if len(f.uploads) != 0 || me.Totals.Rides != 3 || me.Progress.XP < 3600 {
		t.Fatalf("uploads %v, totals %+v, XP %d", f.uploads, me.Totals, me.Progress.XP)
	}
	// The same ride turned measured when saved again (the rider back on the trainer): counted once.
	if st, out := r.uploadRideFinalStream(ride("keys", time.Now().Add(-time.Hour), 120), fitFile(30), powerStream(flat, "")); st != 200 || out["uploadsQueued"] != float64(1) {
		t.Fatalf("measured again: %d %v", st, out)
	}
	r.do("GET", "/api/v1/me", nil, &me)
	earned := map[string]bool{}
	for _, b := range me.Progress.Badges {
		earned[b.ID] = b.Earned
	}
	if !earned["first-ride"] || !earned["km-100"] || earned["rides-10"] {
		t.Fatalf("badges %v", earned)
	}
}

// mixStreams is a's seconds up to `from`, then b's (both from streamOf, the same length).
func mixStreams(t *testing.T, a, b []byte, from int) []byte {
	t.Helper()
	read := func(gz []byte) map[string]any {
		zr, err := gzip.NewReader(bytes.NewReader(gz))
		if err != nil {
			t.Fatal(err)
		}
		var doc map[string]any
		if err := json.NewDecoder(zr).Decode(&doc); err != nil {
			t.Fatal(err)
		}
		return doc
	}
	da, db := read(a), read(b)
	da["src"] = da["src"].(string)[:from] + db["src"].(string)[from:]
	pa, pb := da["p"].([]any), db["p"].([]any)
	da["p"] = append(pa[:from:from], pb[from:]...)
	doc, _ := json.Marshal(da)
	var out bytes.Buffer
	zw := gzip.NewWriter(&out)
	zw.Write(doc)
	zw.Close()
	return out.Bytes()
}

func TestUploadsRetryThenGiveUp(t *testing.T) {
	f := &fakeApps{intervalsKey: "secret-key-123", fail: 503}
	e, up := appsEnv(t, f)
	r := e.rider()
	r.signIn("bo@example.com", "Bo")
	r.do("PUT", "/api/v1/me/connections/intervals", map[string]string{"athleteId": "i42", "apiKey": "secret-key-123"}, nil)
	r.uploadRideFinal(ride("c1", time.Now().Add(-time.Hour), 20), fitFile(50))
	now := time.Now()
	up.SendDue(context.Background(), now)
	var list struct {
		Rides   []store.Ride
		Uploads map[string][]store.UploadStatus
	}
	r.do("GET", "/api/v1/me/rides", nil, &list)
	if s := list.Uploads[list.Rides[0].ID][0]; s.Status != "pending" || !strings.Contains(s.Error, "503") {
		t.Fatalf("after a 503: %+v", s)
	}
	// Not due again for a minute; a refusal (400) then is final.
	up.SendDue(context.Background(), now.Add(10*time.Second))
	f.fail = 400
	up.SendDue(context.Background(), now.Add(2*time.Minute))
	r.do("GET", "/api/v1/me/rides", nil, &list)
	if s := list.Uploads[list.Rides[0].ID][0]; s.Status != "failed" {
		t.Fatalf("after a 400: %+v", s)
	}
	// The ride finished again (left again, or the app back): it goes again, and this time it's taken.
	f.fail = 0
	if st, out := r.uploadRideFinal(ride("c1", time.Now().Add(-time.Hour), 20), fitFile(50)); st != 200 || out["uploadsQueued"] != float64(1) {
		t.Fatalf("finished again: %d %v", st, out)
	}
	up.SendDue(context.Background(), time.Now().Add(time.Minute))
	r.do("GET", "/api/v1/me/rides", nil, &list)
	if s := list.Uploads[list.Rides[0].ID][0]; s.Status != "done" || len(f.uploads) != 1 {
		t.Fatalf("sent again: %+v, uploads %v", s, f.uploads)
	}
}

func TestStravaConnectsAndRefreshesItsToken(t *testing.T) {
	f := &fakeApps{}
	e, up := appsEnv(t, f)
	r := e.rider()
	u := r.signIn("cy@example.com", "Cy")
	noFollow := &http.Client{Jar: r.c.Jar, CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse }}
	res, err := noFollow.Get(e.srv.URL + "/api/v1/connect/strava/start")
	if err != nil || res.StatusCode != 302 {
		t.Fatalf("start = %v %v", res, err)
	}
	loc, _ := url.Parse(res.Header.Get("Location"))
	state := loc.Query().Get("state")
	if loc.Query().Get("client_id") != "cid" || !strings.Contains(loc.Query().Get("scope"), "activity:write") || state == "" {
		t.Fatalf("authorize url = %s", loc)
	}
	// A forged state can't connect someone else's account.
	res, _ = noFollow.Get(e.srv.URL + "/api/v1/connect/strava/callback?code=good&scope=read,activity:write&state=" + url.QueryEscape(u.ID+".9999999999999.AAAA"))
	if !strings.Contains(res.Header.Get("Location"), "connect_error") {
		t.Fatalf("forged state went through: %s", res.Header.Get("Location"))
	}
	// Cy's link opened in another browser (signed in as Dee, or not at all) connects nothing.
	dee := e.rider()
	dee.signIn("dee@example.com", "Dee")
	for _, c := range []*http.Client{{Jar: dee.c.Jar}, {}} {
		c.CheckRedirect = noFollow.CheckRedirect
		res, _ = c.Get(e.srv.URL + "/api/v1/connect/strava/callback?code=good&scope=read,activity:write&state=" + url.QueryEscape(state))
		if !strings.Contains(res.Header.Get("Location"), "connect_error") {
			t.Fatalf("another browser connected Cy's account: %s", res.Header.Get("Location"))
		}
	}
	res, _ = noFollow.Get(e.srv.URL + "/api/v1/connect/strava/callback?code=good&scope=read,activity:write&state=" + url.QueryEscape(state))
	if !strings.HasSuffix(res.Header.Get("Location"), "/?connected=strava") {
		t.Fatalf("callback went to %s", res.Header.Get("Location"))
	}
	var apps struct{ Apps map[string]appState }
	r.do("GET", "/api/v1/me/connections", nil, &apps)
	if !apps.Apps["strava"].Connected || apps.Apps["strava"].Account != "Ana R" {
		t.Fatalf("apps = %+v", apps)
	}
	// The stored token has expired: the upload refreshes it first.
	r.uploadRideFinal(ride("c9", time.Now().Add(-time.Hour), 10), fitFile(30))
	up.SendDue(context.Background(), time.Now())
	if len(f.uploads) != 1 || f.uploads[0] != "strava:fit:Bearer a2:6" {
		t.Fatalf("strava uploads = %v", f.uploads)
	}
	// Done once Strava made the activity (asked again while it processes): its id is kept. A ride
	// Strava refuses once processed (already there from a watch) is shown failed, with its words.
	var list struct {
		Rides   []store.Ride
		Uploads map[string][]store.UploadStatus
	}
	r.do("GET", "/api/v1/me/rides", nil, &list)
	if st := list.Uploads[list.Rides[0].ID]; len(st) != 1 || st[0].Status != "done" || st[0].ExternalID != "5555" {
		t.Fatalf("upload status = %+v", st)
	}
	f.stravaError = "duplicate of activity 4444"
	r.uploadRideFinal(ride("c10", time.Now().Add(-30*time.Minute), 12), fitFile(30))
	up.SendDue(context.Background(), time.Now())
	r.do("GET", "/api/v1/me/rides", nil, &list)
	if st := list.Uploads[list.Rides[0].ID]; len(st) != 1 || st[0].Status != "failed" || !strings.Contains(st[0].Error, "duplicate") {
		t.Fatalf("a duplicate: %+v", st)
	}
}

// A workout planned on intervals.icu for today comes as a .zwo to ride; the ride that followed it
// goes back paired with the plan.
func TestPlannedWorkoutsFromIntervals(t *testing.T) {
	f := &fakeApps{intervalsKey: "secret-key-123"}
	e, up := appsEnv(t, f)
	r := e.rider()
	r.signIn("ana@example.com", "Ana")
	if st := r.do("GET", "/api/v1/me/connections/intervals/planned?date=2026-09-30", nil, nil); st != 404 {
		t.Fatalf("not connected = %d, want 404", st)
	}
	r.do("PUT", "/api/v1/me/connections/intervals", map[string]string{"athleteId": "i42", "apiKey": "secret-key-123"}, nil)
	if st := r.do("GET", "/api/v1/me/connections/intervals/planned?date=30-09-2026", nil, nil); st != 400 {
		t.Fatalf("bad date = %d, want 400", st)
	}
	var out struct{ Workouts []connect.PlannedWorkout }
	if st := r.do("GET", "/api/v1/me/connections/intervals/planned?date=2026-09-30", nil, &out); st != 200 {
		t.Fatalf("planned = %d", st)
	}
	if len(out.Workouts) != 1 || out.Workouts[0].ID != "4321" || out.Workouts[0].Name != "Sweet spot 3x10" || !strings.Contains(out.Workouts[0].File, "SteadyState") || out.Workouts[0].Filename != "Sweet_spot.zwo" {
		t.Fatalf("planned workouts = %+v", out.Workouts)
	}
	// The week ahead: today's and the last day's (the calendar's range is both days included).
	if st := r.do("GET", "/api/v1/me/connections/intervals/planned?date=2026-09-30&days=7", nil, &out); st != 200 || len(out.Workouts) != 2 || out.Workouts[1].Date != "2026-10-06T00:00:00" {
		t.Fatalf("week = %d %+v", st, out.Workouts)
	}
	for _, bad := range []string{"0", "8", "x"} {
		if st := r.do("GET", "/api/v1/me/connections/intervals/planned?date=2026-09-30&days="+bad, nil, nil); st != 400 {
			t.Fatalf("days=%s = %d, want 400", bad, st)
		}
	}
	// Ridden and finished: the upload is paired with the planned event.
	planned := ride("c9", time.Now().Add(-time.Hour), 25)
	planned["plannedEvent"] = "4321"
	if st, body := r.uploadRideFinal(planned, fitFile(100)); st != 200 {
		t.Fatalf("final save = %d %v", st, body)
	}
	up.SendDue(context.Background(), time.Now())
	if len(f.uploads) != 1 || !strings.HasSuffix(f.uploads[0], "@4321") {
		t.Fatalf("uploads = %v, want one paired with 4321", f.uploads)
	}
	bad := ride("c10", time.Now().Add(-time.Hour), 5)
	bad["plannedEvent"] = "12;drop"
	if st, _ := r.uploadRideFinal(bad, fitFile(10)); st != 400 {
		t.Fatalf("bad planned id = %d, want 400", st)
	}
}

// A trainer ride saved as it goes with its seconds, its final save without them (they couldn't be
// made or read): still measured, it goes to the apps and keeps its badges. A browser without
// CompressionStream sends the seconds as plain JSON: read (and kept compressed) as any.
func TestARideStaysMeasuredWithoutItsSeconds(t *testing.T) {
	f := &fakeApps{intervalsKey: "secret-key-123"}
	e, up := appsEnv(t, f)
	r := e.rider()
	r.signIn("rv@example.com", "Rev")
	r.do("PUT", "/api/v1/me/connections/intervals", map[string]string{"athleteId": "i42", "apiKey": "secret-key-123"}, nil)
	flat := make([]float64, 600)
	for i := range flat {
		flat[i] = 250
	}
	at := time.Now().Add(-time.Hour)
	if st, out := r.uploadRideStream(ride("t1", at, 120), fitFile(30), powerStream(flat, "")); st != 200 || out["analysis"] != true {
		t.Fatalf("with its seconds: %d %v", st, out)
	}
	if st, out := r.uploadRideFinalStream(ride("t1", at, 120), fitFile(30), nil); st != 200 || out["uploadsQueued"] != float64(1) {
		t.Fatalf("final save without its seconds: %d %v", st, out)
	}
	up.SendDue(context.Background(), time.Now())
	var me struct {
		Progress struct {
			Badges []struct {
				ID     string
				Earned bool
			}
		}
	}
	r.do("GET", "/api/v1/me", nil, &me)
	if len(f.uploads) != 1 || !me.Progress.Badges[0].Earned {
		t.Fatalf("uploads %v, badges %+v", f.uploads, me.Progress.Badges)
	}
	// Plain JSON seconds, no gzip.
	zr, _ := gzip.NewReader(bytes.NewReader(powerStream(flat, "")))
	plain, _ := io.ReadAll(zr)
	if st, out := r.uploadRideFinalStream(ride("t2", at.Add(-24*time.Hour), 30), fitFile(30), plain); st != 200 || out["analysis"] != true || out["uploadsQueued"] != float64(1) {
		t.Fatalf("plain JSON seconds: %d %v", st, out)
	}
}

// Each key tried asks intervals.icu, which limits this server's address for every rider: an
// account tries a few a minute.
func TestIntervalsKeysTriedAFewAMinute(t *testing.T) {
	f := &fakeApps{intervalsKey: "secret-key-123"}
	e, _ := appsEnv(t, f)
	r := e.rider()
	r.signIn("ana@example.com", "Ana")
	for i := range 5 {
		if st := r.do("PUT", "/api/v1/me/connections/intervals", map[string]string{"athleteId": "i42", "apiKey": "wrong-key-000"}, nil); st != 400 {
			t.Fatalf("try %d = %d, want 400", i, st)
		}
	}
	if st := r.do("PUT", "/api/v1/me/connections/intervals", map[string]string{"athleteId": "i42", "apiKey": "secret-key-123"}, nil); st != 429 {
		t.Fatalf("the sixth try in a minute = %d, want 429", st)
	}
	b := e.rider()
	b.signIn("ben@example.com", "Ben")
	if st := b.do("PUT", "/api/v1/me/connections/intervals", map[string]string{"athleteId": "i43", "apiKey": "secret-key-123"}, nil); st != 200 {
		t.Fatalf("another account = %d, want 200", st)
	}
}
