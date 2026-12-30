package api

import (
	"bytes"
	"compress/gzip"
	"context"
	"encoding/json"
	"fmt"
	"math"
	"mime/multipart"
	"net/http"
	"testing"
	"time"

	"openpack/backend/internal/analysis"
	"openpack/backend/internal/mail"
	"openpack/backend/internal/plans"
	"openpack/backend/internal/store"
)

// steadyStream is a ride's seconds as the game uploads them (stream v1): n seconds on the flat at
// 9 m/s, on a trainer, power stepping between 200 and 320 W every 5 minutes.
func steadyStream(n int) []byte { return sessionStream(n, "") }

// sessionStream is steadyStream ridden as a session (meta.session: its id; "" none).
func sessionStream(n int, session string) []byte {
	p := make([]float64, n)
	for i := range p {
		p[i] = 200 + 120*float64((i/300)%2)
	}
	return powerStream(p, session)
}

// powerStream is a ride on the flat at 9 m/s on a trainer with this power each second.
func powerStream(p []float64, session string) []byte { return streamOf(p, session, 't', 260) }

// streamOf is powerStream from a source ('t' trainer, 'k' keyboard: no measured power) and with
// an FTP (nil: none set).
func streamOf(p []float64, session string, source byte, ftp any) []byte {
	n := len(p)
	col := func(f func(i int) float64) []float64 {
		c := make([]float64, n)
		for i := range c {
			c[i] = f(i)
		}
		return c
	}
	power := func(i int) float64 { return p[i] }
	src := bytes.Repeat([]byte{source}, n)
	measured := any(col(power))
	if source == 'k' {
		measured = make([]any, n) // no power reading: nulls
	}
	doc, _ := json.Marshal(map[string]any{
		"version": 1,
		"meta":    map[string]any{"weightKg": 75, "bikeKg": 8, "cdA": 0.32, "eta": 0.97, "rho": 1.225, "ftp": ftp, "hrMax": 185, "map": "alpine_loop", "routeLength": 4000, "closed": true, "estimated": false, "session": session},
		"t":       col(func(i int) float64 { return float64(i * 1000) }),
		"d":       col(func(i int) float64 { return float64(i) * 9 }),
		"s":       col(func(i int) float64 { return math.Mod(float64(i)*9, 4000) }),
		"alt":     col(func(int) float64 { return 100 }),
		"v":       col(func(int) float64 { return 9 }),
		"p":       measured,
		"sp":      col(power),
		"c":       col(func(int) float64 { return 90 }),
		"hr":      col(func(i int) float64 { return 130 + float64((i/300)%2)*20 }),
		"g":       col(func(int) float64 { return 0 }),
		"w":       col(func(int) float64 { return 0 }),
		"cr":      col(func(int) float64 { return 0.004 }),
		"dr":      col(func(int) float64 { return 0 }),
		"src":     string(src),
		"ev":      [][]any{{0, "start"}},
	})
	var gz bytes.Buffer
	zw := gzip.NewWriter(&gz)
	zw.Write(doc)
	zw.Close()
	return gz.Bytes()
}

func (r *rider) uploadRideStream(ride map[string]any, fit, stream []byte, final ...bool) (int, map[string]any) {
	r.e.t.Helper()
	res, err := r.c.Do(r.rideSave(ride, fit, stream, len(final) > 0 && final[0]))
	if err != nil {
		r.e.t.Fatal(err)
	}
	defer res.Body.Close()
	var out map[string]any
	json.NewDecoder(res.Body).Decode(&out)
	return res.StatusCode, out
}

// rideSave is a ride's save as the game sends it: its summary, FIT file, seconds (nil: none), and
// whether it is the final one.
func (r *rider) rideSave(ride map[string]any, fit, stream []byte, final bool) *http.Request {
	var buf bytes.Buffer
	mw := multipart.NewWriter(&buf)
	summary, _ := json.Marshal(ride)
	mw.WriteField("ride", string(summary))
	if final {
		mw.WriteField("final", "1")
	}
	fw, _ := mw.CreateFormFile("fit", "ride.fit")
	fw.Write(fit)
	if stream != nil {
		sw, _ := mw.CreateFormFile("stream", "ride.json.gz")
		sw.Write(stream)
	}
	mw.Close()
	req, _ := http.NewRequest("POST", r.e.srv.URL+"/api/v1/me/rides", &buf)
	req.Header.Set("Content-Type", mw.FormDataContentType())
	return req
}

// A signed-in rider's ride with its seconds is analysed when saved; the analysis is theirs alone,
// goes with the ride, and their fitness is built from it.
func TestRideAnalysis(t *testing.T) {
	e := newEnv(t, plans.Free)
	ana, ben := e.rider(), e.rider()
	ana.signIn("ana@example.com", "Ana")
	ben.signIn("ben@example.com", "Ben")
	start := time.Now().Add(-2 * time.Hour)
	status, out := ana.uploadRideStream(ride("r1", start, 16.2), fitFile(64), steadyStream(1800))
	if status != 200 || out["analysis"] != true {
		t.Fatalf("save with stream → %d %v", status, out)
	}
	id := out["ride"].(map[string]any)["id"].(string)
	var a struct {
		Version int
		Summary struct {
			MovingS float64
			Power   struct {
				Source            string
				Avg, NP, TSS, FTP float64
			}
			HR *struct{ Avg float64 }
		}
		Energy struct{ Pedal, Drivetrain, Aero, Rolling, GravityUp, GravityDown, Kinetic, Residual, ResidualPct float64 }
		Curve  []struct {
			S int
			W float64
		}
		Series struct{ D []float64 }
	}
	if st := ana.do("GET", "/api/v1/me/rides/"+id+"/analysis", nil, &a); st != 200 {
		t.Fatalf("analysis → %d", st)
	}
	p := a.Summary.Power
	// TSS from its own NP, as Coggan defines it: hours × IF² × 100.
	if a.Version != analysis.AlgoVersion || p.Source != "measured" || math.Abs(p.Avg-260) > 1 || p.NP < p.Avg || p.FTP != 260 || math.Abs(p.TSS-0.5*math.Pow(p.NP/260, 2)*100) > 0.5 {
		t.Fatalf("power = %+v", p)
	}
	if a.Summary.HR == nil || math.Abs(a.Summary.HR.Avg-140) > 1 || len(a.Curve) == 0 || a.Curve[0].S != 1 || len(a.Series.D) == 0 {
		t.Fatalf("hr %+v, curve %d points, series %d", a.Summary.HR, len(a.Curve), len(a.Series.D))
	}
	// 30 min at 260 W: 468 kJ pedalled, more of it into the air than the tyres on the flat, and the
	// account adds up (this made-up ride holds 9 m/s whatever the power, so its residual is large:
	// the physics' own closure is internal/analysis's energy test).
	en := a.Energy
	if math.Abs(en.Pedal-468) > 2 || en.Aero < en.Rolling || math.Abs(en.Pedal-(en.Drivetrain+en.Aero+en.Rolling+en.GravityUp-en.GravityDown+en.Kinetic+en.Residual)) > 0.5 {
		t.Fatalf("energy = %+v", en)
	}
	// Ben can't read Ana's.
	if st := ben.do("GET", "/api/v1/me/rides/"+id+"/analysis", nil, nil); st != 404 {
		t.Fatalf("another rider's analysis → %d", st)
	}
	// A ride saved without its seconds (an older game) has none, and says why.
	_, out = ana.uploadRideStream(ride("r2", start.Add(time.Hour), 5), fitFile(64), nil)
	var why struct{ Error struct{ Code string } }
	if st := ana.do("GET", "/api/v1/me/rides/"+out["ride"].(map[string]any)["id"].(string)+"/analysis", nil, &why); st != 404 || why.Error.Code != "no_analysis" {
		t.Fatalf("no stream → %d %+v", st, why)
	}
	// Seconds that aren't a stream don't cost the ride.
	status, out = ana.uploadRideStream(ride("r3", start.Add(-time.Hour), 5), fitFile(64), []byte("not gzip"))
	if msg, _ := out["analysis"].(string); status != 200 || msg == "" {
		t.Fatalf("bad stream → %d %v", status, out)
	}
	// Fitness: the analysed ride's load today, its curve, a model that asks for more efforts.
	var f struct {
		Rides   int
		Curve90 []struct {
			S int
			W float64
		}
		Model struct {
			OK   bool
			Need string
		}
		PMC []struct {
			Day string
			TSS float64
		}
		Riding struct {
			Rides   int
			MovingS float64
		}
	}
	if st := ana.do("GET", "/api/v1/me/fitness?tz=60", nil, &f); st != 200 {
		t.Fatalf("fitness → %d", st)
	}
	// The ride's load on its own day, in the rider's time zone (an hour east of UTC here).
	rideDay, load := start.UTC().Add(time.Hour).Format("2006-01-02"), 0.0
	for _, d := range f.PMC {
		if d.Day == rideDay {
			load = d.TSS
		}
	}
	if f.Rides != 1 || len(f.Curve90) == 0 || f.Model.OK || f.Model.Need == "" || len(f.PMC) != 181 || load == 0 {
		t.Fatalf("fitness = %d rides, %d curve points, model %+v, %d days, %s load %v", f.Rides, len(f.Curve90), f.Model, len(f.PMC), rideDay, load)
	}
	// How the rider rides, read from the analysis kept in the database.
	if f.Riding.Rides != 1 || f.Riding.MovingS <= 0 {
		t.Fatalf("riding %+v", f.Riding)
	}
	// The analysis goes with its ride.
	if st := ana.do("DELETE", "/api/v1/me/rides/"+id, nil, nil); st != 204 {
		t.Fatalf("delete → %d", st)
	}
	if st := ana.do("GET", "/api/v1/me/rides/"+id+"/analysis", nil, nil); st != 404 {
		t.Fatalf("deleted ride's analysis → %d", st)
	}
}

// What changed: a change past both fits' error is marked; one within it isn't; no fit, no change.
func TestModelChange(t *testing.T) {
	then := analysis.Model{OK: true, CP: 268, CPSEE: 2, WPrime: 21000, WPrimeSEE: 900, LongEfforts: 6}
	now := analysis.Model{OK: true, CP: 279, CPSEE: 2.5, WPrime: 20000, WPrimeSEE: 1000, LongEfforts: 6}
	c := modelChange(then, now, 1)
	if c["cp"].(map[string]any)["beyond"] != true || c["wPrime"].(map[string]any)["beyond"] != false {
		t.Fatalf("change %+v", c)
	}
	// The same 11 W from one effort each: within the days' spread (a few per cent a day), not a change.
	then.LongEfforts, now.LongEfforts = 1, 1
	if c := modelChange(then, now, 1); c["cp"].(map[string]any)["beyond"] != false {
		t.Fatalf("one effort each: %+v", c)
	}
	if modelChange(analysis.Model{}, now, 1) != nil {
		t.Fatal("a change from no model")
	}
}

// A ride's races go with it to the account (shown on any device), a time trial marked so; ones no
// race could be are refused.
func TestRideRaces(t *testing.T) {
	e := newEnv(t, plans.Free)
	ana := e.rider()
	ana.signIn("ana@example.com", "Ana")
	start := time.Now().Add(-time.Hour)
	r := ride("race1", start, 12)
	r["races"] = []map[string]any{{"at": start.Add(10 * time.Minute).UnixMilli(), "distance": 5000, "timeMs": 480000, "place": 2, "of": 7, "category": "trainer", "verdict": "verified", "tt": true}}
	if status, out := ana.uploadRideStream(r, fitFile(64), nil); status != 200 {
		t.Fatalf("save with a race → %d %v", status, out)
	}
	var list struct {
		Rides []struct {
			ClientID string
			Races    []struct {
				Place, Of int
				Category  string
				TT        bool
			}
		}
	}
	ana.do("GET", "/api/v1/me/rides", nil, &list)
	if len(list.Rides) != 1 || len(list.Rides[0].Races) != 1 || list.Rides[0].Races[0].Place != 2 || list.Rides[0].Races[0].Category != "trainer" || !list.Rides[0].Races[0].TT {
		t.Fatalf("rides %+v", list.Rides)
	}
	// Continued from "Your rides" a day later: a race ridden 26 h after the ride began.
	long := ride("race3", time.Now().Add(-30*time.Hour), 12)
	long["races"] = []map[string]any{{"at": time.Now().Add(-4 * time.Hour).UnixMilli(), "distance": 5000, "timeMs": 480000, "place": 1, "of": 1, "category": "trainer", "verdict": "verified"}}
	if status, out := ana.uploadRideStream(long, fitFile(64), nil); status != 200 {
		t.Fatalf("a race in a continued ride → %d %v", status, out)
	}
	bad := ride("race2", start, 12)
	bad["races"] = []map[string]any{{"at": start.UnixMilli(), "distance": 5000, "timeMs": 480000, "place": 9, "of": 7, "category": "trainer"}}
	if status, _ := ana.uploadRideStream(bad, fitFile(64), nil); status != 400 {
		t.Fatalf("a place past the field → %d", status)
	}
}

// The companion's pick reads a rider's last four weeks of analysed rides from any device: each
// ride's end, moving time, NP and FTP on measured power, and the session ridden; a bad session id
// is dropped, and nobody reads another rider's.
func TestToday(t *testing.T) {
	e := newEnv(t, plans.Free)
	ana, ben := e.rider(), e.rider()
	ana.signIn("ana@example.com", "Ana")
	ben.signIn("ben@example.com", "Ben")
	start := time.Now().Add(-30 * time.Hour)
	if st, out := ana.uploadRideStream(ride("r1", start, 16.2), fitFile(64), sessionStream(1800, "coach-hard-30")); st != 200 || out["analysis"] != true {
		t.Fatalf("save → %d %v", st, out)
	}
	if st, out := ana.uploadRideStream(ride("r2", start.Add(-5*24*time.Hour), 16.2), fitFile(64), sessionStream(1800, "../etc")); st != 200 || out["analysis"] != true {
		t.Fatalf("save → %d %v", st, out)
	}
	var got struct {
		Rides []struct {
			ID       string
			At, Time int64
			NP, FTP  float64
			Measured float64
			Session  string
		}
	}
	if st := ana.do("GET", "/api/v1/me/today", nil, &got); st != 200 || len(got.Rides) != 2 {
		t.Fatalf("today → %d %+v", st, got)
	}
	r := got.Rides[0]
	if r.ID != "r1" || r.Session != "coach-hard-30" || r.Measured != 1 || r.FTP != 260 || r.NP < 260 || r.Time < 1700 || r.At < start.UnixMilli()+1700*1000 {
		t.Fatalf("newest ride = %+v", r)
	}
	if got.Rides[1].Session != "" {
		t.Fatalf("a bad session id kept: %q", got.Rides[1].Session)
	}
	var other struct{ Rides []any }
	if st := ben.do("GET", "/api/v1/me/today", nil, &other); st != 200 || len(other.Rides) != 0 {
		t.Fatalf("another rider's → %d %d", st, len(other.Rides))
	}
}

// A rider's W′ recovery rate: rides that ran W′ down bound it; two of them set it on their model,
// in their fitness and in each ride's analysis (from the rides before it, not itself).
func TestRecovery(t *testing.T) {
	e := newEnv(t, plans.Free)
	cleo := e.rider()
	cleo.signIn("cleo@example.com", "Cleo")
	// Five all-out efforts on Morton's curve (CP 250 W, W′ 20 kJ, Pmax 1000 W), a ride each.
	const cp, wp = 250.0, 20000.0
	morton := func(s float64) float64 { return cp + wp/(s+wp/750) }
	start := time.Now().Add(-20 * 24 * time.Hour)
	for i, s := range []int{5, 180, 300, 720, 1200} {
		p := append(append(repeatW(150, 600), repeatW(morton(float64(s)), s)...), repeatW(120, 600)...)
		if st, out := cleo.uploadRideStream(ride(fmt.Sprintf("m%d", i), start.Add(time.Duration(i)*24*time.Hour), 10), fitFile(64), powerStream(p, "")); st != 200 || out["analysis"] != true {
			t.Fatalf("model ride → %d %v", st, out)
		}
	}
	// 20/40s to failure (minutes, as in the lab) by a rider whose W′ comes back twice as fast as
	// Skiba's model has it.
	var last string
	for i := range 3 {
		p := append(repeatW(150, 600), toFailure(cp, wp, 2, 560+15*float64(i))...)
		st, out := cleo.uploadRideStream(ride(fmt.Sprintf("iv%d", i), time.Now().Add(-time.Duration(3-i)*24*time.Hour), 10), fitFile(64), powerStream(p, "coach-hard-30"))
		if st != 200 || out["analysis"] != true {
			t.Fatalf("interval ride → %d %v", st, out)
		}
		last = out["ride"].(map[string]any)["id"].(string)
	}
	var f struct {
		Model struct {
			OK         bool
			CP, WPrime float64
		}
		Recovery struct {
			R      float64
			Rides  int
			Bounds []float64
		}
	}
	if st := cleo.do("GET", "/api/v1/me/fitness", nil, &f); st != 200 || !f.Model.OK {
		t.Fatalf("fitness → %d, model %+v", st, f.Model)
	}
	// The sessions are curve points too: past half of W′ a rider who recovers this fast gains
	// from easing (Skiba's rate itself never does), so they beat the continuous curve and lift CP,
	// and the rate is measured against that model (the analysis tests check it against a fixed
	// one). The three sessions bound it (the model rides don't), and it rose.
	if f.Recovery.Rides != 3 || f.Recovery.R < 1.3 || f.Recovery.R != analysis.FitRecovery(f.Recovery.Bounds).R {
		t.Fatalf("recovery %+v", f.Recovery)
	}
	// The last ride's analysis: the rate the two before it showed (this one showed a little more:
	// at most a sliver under zero, where Skiba's rate has it thousands of joules under).
	var a struct {
		WBal struct {
			Recovery, Min, WPrime float64
			Breach                bool
		}
	}
	if st := cleo.do("GET", "/api/v1/me/rides/"+last+"/analysis", nil, &a); st != 200 || a.WBal.Recovery < 1.3 || a.WBal.Min < -.05*a.WBal.WPrime {
		t.Fatalf("last ride's balance %+v", a.WBal)
	}
	// Riding often: 32 easy rides after them (kept at the faster rate, their low at Skiba's rate
	// near full) don't use up the reads, and the rate stays.
	for i := range 32 {
		if st, out := cleo.uploadRideStream(ride(fmt.Sprintf("easy%d", i), time.Now().Add(-time.Duration(60-i)*time.Minute), 5), fitFile(64), powerStream(repeatW(150, 600), "")); st != 200 || out["analysis"] != true {
			t.Fatalf("easy ride → %d %v", st, out)
		}
	}
	var again struct {
		Recovery struct {
			R     float64
			Rides int
		}
	}
	if st := cleo.do("GET", "/api/v1/me/fitness", nil, &again); st != 200 || again.Recovery.Rides != 3 || again.Recovery.R != f.Recovery.R {
		t.Fatalf("after 32 easy rides: %+v, was %+v", again.Recovery, f.Recovery)
	}
	// ?except=<client id>: the fitness without that ride (its curve out of curveAll).
	var all, without struct {
		CurveAll []struct {
			S    int
			W    float64
			Ride string
		}
	}
	cleo.do("GET", "/api/v1/me/fitness", nil, &all)
	cleo.do("GET", "/api/v1/me/fitness?except=m0", nil, &without)
	if len(all.CurveAll) == 0 || all.CurveAll[0].S != 1 || len(without.CurveAll) == 0 || without.CurveAll[0].W >= all.CurveAll[0].W {
		t.Fatalf("except m0 (the 5 s effort at Pmax): %+v → %+v", all.CurveAll[:1], without.CurveAll[:1])
	}
	// A rider with no model has no rate but the model's.
	dan := e.rider()
	dan.signIn("dan@example.com", "Dan")
	if st := dan.do("GET", "/api/v1/me/fitness", nil, &f); st != 200 || f.Recovery.R != 1 || f.Recovery.Rides != 0 {
		t.Fatalf("no rides: %+v", f.Recovery)
	}
}

func repeatW(w float64, n int) []float64 {
	p := make([]float64, n)
	for i := range p {
		p[i] = w
	}
	return p
}

// toFailure: 20 s at `work`, 40 s at 150 W, by a rider whose W′ recovers at `rate` times Skiba's
// model, until their W′ is gone; then 5 minutes easy. The work is raised 25 W at a time until the
// session fails within an hour.
func toFailure(cp, wp, rate, work float64) []float64 {
	for ; ; work += 25 {
		var p []float64
		w := wp
		for len(p) < 3600 {
			x := work
			if len(p)%60 >= 20 {
				x = 150
			}
			next := wp - (wp-w)*math.Exp(-rate*(cp-x)/wp)
			if x > cp {
				next = w - (x - cp)
			}
			if next < 0 {
				return append(p, repeatW(120, 300)...)
			}
			w, p = min(next, wp), append(p, x)
		}
	}
}

// Durability in the fitness: a long ride's best late efforts against its fresh ones; a ride kept
// from an older analysis is made again (oldest first), with them.
func TestDurabilityAndReanalyse(t *testing.T) {
	e := newEnv(t, plans.Free)
	eve := e.rider()
	u := eve.signIn("eve@example.com", "Eve")
	// 75 kg: 5 min at 320 W, 200 W to 10 kJ/kg (750 kJ), 5 min at 300 W, an hour easy.
	long := append(append(append(repeatW(320, 300), repeatW(200, 3270)...), repeatW(300, 300)...), repeatW(150, 3600)...)
	st, out := eve.uploadRideStream(ride("long", time.Now().Add(-48*time.Hour), 60), fitFile(64), powerStream(long, ""))
	if st != 200 || out["analysis"] != true {
		t.Fatalf("long ride → %d %v", st, out)
	}
	id := out["ride"].(map[string]any)["id"].(string)
	if st, out := eve.uploadRideStream(ride("short", time.Now().Add(-24*time.Hour), 15), fitFile(64), powerStream(repeatW(250, 1800), "")); st != 200 || out["analysis"] != true {
		t.Fatalf("short ride → %d %v", st, out)
	}
	type best struct {
		After, S int
		W        float64
		Ride     string
	}
	var f struct {
		Durability struct {
			Best    []best
			Reached map[string]int
		}
	}
	if st := eve.do("GET", "/api/v1/me/fitness", nil, &f); st != 200 {
		t.Fatalf("fitness → %d", st)
	}
	at := func(after, s int) best {
		for _, b := range f.Durability.Best {
			if b.After == after && b.S == s {
				return b
			}
		}
		return best{}
	}
	if at(0, 300).W != 320 || at(10, 300).W != 300 || at(10, 300).Ride != id || at(20, 300).W != 0 || f.Durability.Reached["10"] != 1 || f.Durability.Reached["20"] != 0 {
		t.Fatalf("durability %+v", f.Durability)
	}
	// An analysis kept from an older version: made again, durability and all.
	if err := e.store.SaveAnalysis(context.Background(), id, 1, 0, []byte("[]"), []byte(`{"version":1}`)); err != nil {
		t.Fatal(err)
	}
	if list, _ := e.store.OutdatedAnalyses(context.Background(), analysis.AlgoVersion); len(list) != 1 || list[0].RideID != id {
		t.Fatalf("outdated %+v", list)
	}
	New(Options{Store: e.store, Keyed: e.keyed, Mailer: mail.Log{}, Dev: true}).Reanalyse(context.Background())
	doc, algo, err := e.store.RideAnalysis(context.Background(), u.ID, id)
	if list, _ := e.store.OutdatedAnalyses(context.Background(), analysis.AlgoVersion); len(list) != 0 || err != nil || algo != analysis.AlgoVersion || !bytes.Contains(doc, []byte(`"durability"`)) {
		t.Fatalf("made again: algo %d, %d outdated, err %v", algo, len(list), err)
	}
}

// Fitness says what it reads: "your best" over rides with power (not keyboard rides), and rides
// with power but no FTP set counted apart (they carry no load), with Ask saying so too.
func TestFitnessCountsPowerRidesAndLoad(t *testing.T) {
	e := newEnv(t, plans.Free)
	fay := e.rider()
	fay.signIn("fay@example.com", "Fay")
	now := time.Now()
	for i, up := range []struct {
		src byte
		ftp any
	}{{'k', 260}, {'k', 260}, {'t', nil}} {
		if st, out := fay.uploadRideStream(ride(fmt.Sprintf("f%d", i), now.Add(-time.Duration(3-i)*24*time.Hour), 10), fitFile(64), streamOf(repeatW(220, 1800), "", up.src, up.ftp)); st != 200 || out["analysis"] != true {
			t.Fatalf("upload %d → %d %v", i, st, out)
		}
	}
	var f struct{ Rides, PowerRides, NoLoad int }
	if st := fay.do("GET", "/api/v1/me/fitness?tz=60&zone=Europe/Belgrade", nil, &f); st != 200 || f.Rides != 3 || f.PowerRides != 1 || f.NoLoad != 1 {
		t.Fatalf("fitness %d %+v", st, f)
	}
}

// A ride with no FTP set carries a load all the same once the rider's max heart rate is known: its
// heart rate against 90 % of it; the fitness says where the load came from. Without it, none.
func TestFitnessLoadFromTheHeart(t *testing.T) {
	e := newEnv(t, plans.Free)
	dee := e.rider()
	dee.signIn("dee@example.com", "Dee")
	start := time.Now().Add(-2 * time.Hour)
	p := make([]float64, 1800)
	for i := range p {
		p[i] = 200 + 120*float64((i/300)%2)
	}
	if st, out := dee.uploadRideStream(ride("h1", start, 16.2), fitFile(64), streamOf(p, "", 't', nil)); st != 200 || out["analysis"] != true {
		t.Fatalf("upload → %d %v", st, out)
	}
	type fitness struct {
		NoLoad   int
		LoadFrom map[string]int
		PMC      []struct{ TSS float64 }
	}
	get := func() (f fitness, load float64) {
		t.Helper()
		if st := dee.do("GET", "/api/v1/me/fitness", nil, &f); st != 200 {
			t.Fatalf("fitness → %d", st)
		}
		for _, d := range f.PMC {
			load += d.TSS
		}
		return f, load
	}
	if f, load := get(); load != 0 || f.NoLoad != 1 || len(f.LoadFrom) != 0 {
		t.Fatalf("no FTP, no max: load %v, %+v", load, f)
	}
	if st := dee.do("PUT", "/api/v1/me/preferences", map[string]any{"preferences": map[string]any{"op:hrMax": "185"}, "version": 0}, nil); st != 200 {
		t.Fatalf("preferences → %d", st)
	}
	// Half an hour at 140 bpm against 166.5 (90 % of 185): 0.5 × 0.84² × 100 ≈ 35.
	if f, load := get(); load < 33 || load > 38 || f.NoLoad != 0 || f.LoadFrom["hr"] != 1 {
		t.Fatalf("max set: load %v, %+v", load, f)
	}
}

// An account's ride streams are analysed one at a time: a save while its last is still being
// analysed is kept without its seconds (the next save brings them), not queued behind it, so one
// account's uploads can't hold everyone's saves.
func TestAnAccountsStreamsOpenOneAtATime(t *testing.T) {
	e := newEnv(t, plans.Free)
	ana := e.rider()
	u := ana.signIn("ana@example.com", "Ana")
	start := time.Now().Add(-2 * time.Hour)
	if !e.api.streaming.take(u.ID) {
		t.Fatal("a stream already open")
	}
	status, out := ana.uploadRideStream(ride("r1", start, 16.2), fitFile(64), steadyStream(1800))
	if status != 200 || out["analysis"] != streamBusy || out["ride"] == nil {
		t.Fatalf("while one is open: %d %v", status, out["analysis"])
	}
	e.api.streaming.give(u.ID)
	status, out = ana.uploadRideStream(ride("r1", start, 16.2), fitFile(64), steadyStream(1800))
	if status != 200 || out["analysis"] != true {
		t.Fatalf("the next save: %d %v", status, out["analysis"])
	}
}

// The model, the FTP it offers and the best curves come from measured power only (a trainer or
// power meter, with or without some keyboard seconds): watts a basic trainer guesses from wheel
// speed stay out.
func TestModelCurvesAreMeasuredOnly(t *testing.T) {
	curve := []byte(`[{"s":1200,"w":300}]`)
	loads := []store.RideLoad{
		{RideID: "m", Source: "measured", Curve: curve},
		{RideID: "x", Source: "mixed", Curve: curve},
		{RideID: "e", Source: "estimated", Curve: curve},
		{RideID: "k", Source: "keyboard", Curve: curve},
	}
	got := rideCurves(loads, func(store.RideLoad) bool { return true })
	if len(got) != 2 || got["m"].Curve == nil || got["x"].Curve == nil {
		t.Fatalf("curves from %v", got)
	}
}

// A ride's final save has no later save to bring its seconds: while the account's last is still
// being analysed it waits its turn, and is analysed, not kept without them.
func TestAFinalSaveWaitsItsTurn(t *testing.T) {
	e := newEnv(t, plans.Free)
	ana := e.rider()
	u := ana.signIn("ana@example.com", "Ana")
	if !e.api.streaming.take(u.ID) {
		t.Fatal("a stream already open")
	}
	go func() { time.Sleep(400 * time.Millisecond); e.api.streaming.give(u.ID) }()
	status, out := ana.uploadRideStream(ride("r1", time.Now().Add(-2*time.Hour), 16.2), fitFile(64), steadyStream(1800), true)
	if status != 200 || out["analysis"] != true {
		t.Fatalf("the final save: %d %v", status, out["analysis"])
	}
}

// A final save whose turn doesn't come answers in time (the game server's proxy cuts a call at
// 30 s), saved without its seconds; one whose rider's connection went while it waited is saved too.
func TestAFinalSaveAnswersInTime(t *testing.T) {
	was := finalWait
	finalWait = 600 * time.Millisecond
	defer func() { finalWait = was }()
	e := newEnv(t, plans.Free)
	ana := e.rider()
	u := ana.signIn("ana@example.com", "Ana")
	if !e.api.streaming.take(u.ID) {
		t.Fatal("a stream already open")
	}
	start := time.Now()
	status, out := ana.uploadRideStream(ride("r1", time.Now().Add(-2*time.Hour), 16.2), fitFile(64), steadyStream(1800), true)
	if took := time.Since(start); status != 200 || out["analysis"] != streamBusy || took > 3*time.Second {
		t.Fatalf("the final save: %d %v after %v", status, out["analysis"], took)
	}
	// Gone while it waits for a place: the call is cut, the ride is saved all the same.
	e.api.streaming.give(u.ID)
	for i := 0; i < cap(e.api.streams); i++ {
		e.api.streams <- struct{}{}
	}
	defer func() {
		for i := 0; i < cap(e.api.streams); i++ {
			<-e.api.streams
		}
	}()
	gone := &http.Client{Jar: ana.c.Jar, Timeout: 200 * time.Millisecond}
	if res, err := gone.Do(ana.rideSave(ride("r2", time.Now().Add(-time.Hour), 8.1), fitFile(64), steadyStream(900), true)); err == nil {
		res.Body.Close()
		t.Fatal("the call wasn't cut")
	}
	var list struct{ Rides []struct{ ID string } }
	for i := 0; i < 40 && len(list.Rides) < 2; i++ {
		time.Sleep(50 * time.Millisecond)
		ana.do("GET", "/api/v1/me/rides", nil, &list)
	}
	if len(list.Rides) != 2 {
		t.Fatalf("rides %+v", list.Rides)
	}
}

// Durability is measured power's, as the power profile is: a basic trainer's wheel-speed guess at
// 260 W for two hours made every durability tile.
func TestDurabilityIsMeasuredPowersOnly(t *testing.T) {
	e := newEnv(t, plans.Free)
	ivy := e.rider()
	ivy.signIn("ivy@example.com", "Ivy")
	if st, out := ivy.uploadRideStream(ride("guess", time.Now().Add(-24*time.Hour), 60), fitFile(64), streamOf(repeatW(260, 7200), "", 'e', 260)); st != 200 || out["analysis"] != true {
		t.Fatalf("estimated ride → %d %v", st, out)
	}
	var f struct {
		Durability struct {
			Best    []struct{ W float64 }
			Reached map[string]int
		}
	}
	if st := ivy.do("GET", "/api/v1/me/fitness", nil, &f); st != 200 {
		t.Fatalf("fitness → %d", st)
	}
	for _, b := range f.Durability.Best {
		if b.W > 0 {
			t.Fatalf("durability from an estimate: %+v", f.Durability)
		}
	}
}

// A ride analysed again as it is viewed opens its stream in turn (each can be tens of MB, and the
// rooms share the memory): with both turns taken the view waits; one given back, it is made. The
// recovery's reads wait their own turn, and stop when the request goes.
func TestStreamsOpenInTurn(t *testing.T) {
	e := newEnv(t, plans.Free)
	ana := e.rider()
	user := ana.signIn("ana@example.com", "Ana")
	status, out := ana.uploadRideStream(ride("r1", time.Now().Add(-2*time.Hour), 16.2), fitFile(64), steadyStream(1800))
	if status != 200 || out["analysis"] != true {
		t.Fatalf("save with stream → %d %v", status, out)
	}
	id := out["ride"].(map[string]any)["id"].(string)
	// Kept by an older version: a view makes it again from the stream.
	if err := e.store.SaveAnalysis(context.Background(), id, analysis.AlgoVersion-1, 0, []byte("[]"), []byte("{}")); err != nil {
		t.Fatal(err)
	}
	for range cap(e.api.views) {
		e.api.views <- struct{}{}
	}
	req, _ := http.NewRequest("GET", e.srv.URL+"/api/v1/me/rides/"+id+"/analysis", nil)
	waiting := *ana.c
	waiting.Timeout = 300 * time.Millisecond
	if res, err := waiting.Do(req); err == nil {
		res.Body.Close()
		t.Fatalf("made with both turns taken: %d", res.StatusCode)
	}
	<-e.api.views
	var a struct{ Version int }
	if st := ana.do("GET", "/api/v1/me/rides/"+id+"/analysis", nil, &a); st != 200 || a.Version != analysis.AlgoVersion {
		t.Fatalf("its turn → %d %+v", st, a)
	}
	for range cap(e.api.reads) {
		e.api.reads <- struct{}{}
	}
	ctx, cancel := context.WithTimeout(context.Background(), 100*time.Millisecond)
	defer cancel()
	if _, _, read := e.api.readBound(ctx, user.ID, id, analysis.Model{OK: true, CP: 250, WPrime: 20000}); read {
		t.Fatal("read with both turns taken")
	}
	<-e.api.reads
	if _, _, read := e.api.readBound(context.Background(), user.ID, id, analysis.Model{OK: true, CP: 250, WPrime: 20000}); !read {
		t.Fatal("not read on its turn")
	}
}

// A ride whose analysis panics is left as it was and the others are made again: a new analysis
// version makes every stored ride again at the start, outside any request, and one such ride took
// the API down at every start.
func TestReanalyseOutlivesARideThatPanics(t *testing.T) {
	e := newEnv(t, plans.Free)
	eve := e.rider()
	eve.signIn("eve@example.com", "Eve")
	var ids []string
	for i, at := range []time.Duration{48 * time.Hour, 24 * time.Hour} {
		st, out := eve.uploadRideStream(ride(fmt.Sprintf("r%d", i), time.Now().Add(-at), 15), fitFile(64), powerStream(repeatW(250, 600), ""))
		if st != 200 || out["analysis"] != true {
			t.Fatalf("ride %d → %d %v", i, st, out)
		}
		id := out["ride"].(map[string]any)["id"].(string)
		if err := e.store.SaveAnalysis(context.Background(), id, 1, 0, []byte("[]"), []byte(`{"version":1}`)); err != nil {
			t.Fatal(err)
		}
		ids = append(ids, id)
	}
	calls := 0
	analyze = func(s analysis.Stream, o analysis.Options) analysis.Analysis {
		if calls++; calls == 1 {
			panic("an analysis that panics")
		}
		return analysis.Analyze(s, o)
	}
	defer func() { analyze = analysis.Analyze }()
	New(Options{Store: e.store, Keyed: e.keyed, Mailer: mail.Log{}, Dev: true}).Reanalyse(context.Background())
	list, _ := e.store.OutdatedAnalyses(context.Background(), analysis.AlgoVersion)
	if len(list) != 1 || list[0].RideID != ids[0] {
		t.Fatalf("outdated after: %+v (rides %v)", list, ids)
	}
}

// A free plan keeps 60 days of rides, not of fitness: a rider who rode an hour at FTP (TSS 100)
// every other day for 100 days keeps the same fitness, fatigue and form after the sweep takes the
// older rides (it was fitness 44.8 → 37.6, form −7.7 → −15.1). A ride the rider deletes takes its
// load along.
func TestFitnessOutlivesTheFreePlansRides(t *testing.T) {
	e := newEnv(t, plans.Free)
	fay := e.rider()
	fay.signIn("fay@example.com", "Fay")
	now := time.Now()
	newest := ""
	for i := range 50 {
		start := now.Add(-time.Duration(99-2*i)*24*time.Hour - 2*time.Hour)
		st, out := fay.uploadRideStream(ride(fmt.Sprintf("r%d", i), start, 32), fitFile(64), streamOf(repeatW(250, 3600), "", 't', 250))
		if st != 200 || out["analysis"] != true {
			t.Fatalf("upload %d → %d %v", i, st, out)
		}
		newest = out["ride"].(map[string]any)["id"].(string)
	}
	type day struct {
		Day                string
		TSS, CTL, ATL, TSB float64
	}
	today := func() (int, day) {
		var f struct {
			Rides int
			PMC   []day
		}
		if st := fay.do("GET", "/api/v1/me/fitness?tz=0&zone=UTC", nil, &f); st != 200 {
			t.Fatalf("fitness → %d", st)
		}
		return f.Rides, f.PMC[len(f.PMC)-1]
	}
	_, kept := today()
	if n, err := e.store.SweepRides(context.Background(), now); err != nil || n == 0 {
		t.Fatalf("swept %d rides, %v", n, err)
	}
	if rides, swept := today(); rides != 50 || math.Abs(swept.CTL-kept.CTL) > 1e-9 || math.Abs(swept.ATL-kept.ATL) > 1e-9 || math.Abs(swept.TSB-kept.TSB) > 1e-9 {
		t.Fatalf("after the sweep: %d rides, %+v; before it %+v", rides, swept, kept)
	}
	if st := fay.do("DELETE", "/api/v1/me/rides/"+newest, nil, nil); st != 204 {
		t.Fatalf("delete → %d", st)
	}
	if rides, after := today(); rides != 49 || after.ATL >= kept.ATL {
		t.Fatalf("after deleting the newest ride: %d rides, fatigue %.1f (was %.1f)", rides, after.ATL, kept.ATL)
	}
}

// Rides with power of any kind count as power (powerLoads), those the plan let go too: a basic
// trainer's rides with no FTP set ask for an FTP (it was told keyboard rides carry no load), and a
// free rider back after 200 days is no keyboard rider.
func TestFitnessCountsRidesWithPower(t *testing.T) {
	e := newEnv(t, plans.Free)
	ivy, fay := e.rider(), e.rider()
	ivy.signIn("ivy@example.com", "Ivy")
	fay.signIn("fay@example.com", "Fay")
	for i := range 3 {
		if st, out := ivy.uploadRideStream(ride(fmt.Sprintf("g%d", i), time.Now().Add(-time.Duration(24*(i+1))*time.Hour), 30), fitFile(64), streamOf(repeatW(200, 3600), "", 'e', nil)); st != 200 || out["analysis"] != true {
			t.Fatalf("upload → %d %v", st, out)
		}
		if st, out := fay.uploadRideStream(ride(fmt.Sprintf("m%d", i), time.Now().Add(-time.Duration(200+i)*24*time.Hour), 30), fitFile(64), streamOf(repeatW(250, 3600), "", 't', 250)); st != 200 || out["analysis"] != true {
			t.Fatalf("upload → %d %v", st, out)
		}
	}
	if n, err := e.store.SweepRides(context.Background(), time.Now()); err != nil || n != 3 {
		t.Fatalf("swept %d, %v", n, err)
	}
	var f struct{ Rides, PowerRides, PowerLoads, NoLoad int }
	if st := ivy.do("GET", "/api/v1/me/fitness?tz=0&zone=UTC", nil, &f); st != 200 || f.PowerLoads != 3 || f.NoLoad != 3 || f.PowerRides != 0 {
		t.Fatalf("basic trainer, no FTP → %d %+v", st, f)
	}
	if st := fay.do("GET", "/api/v1/me/fitness?tz=0&zone=UTC", nil, &f); st != 200 || f.Rides != 3 || f.PowerLoads != 3 || f.PowerRides != 0 {
		t.Fatalf("back after 200 days → %d %+v", st, f)
	}
}

// A ride the plan let go with no FTP set for it: its load from the power model's FTP, from the
// normalized power and seconds kept of it (no heart rate is kept): an hour at the model's FTP is 100.
func TestAKeptRideTakesTheModelsLoad(t *testing.T) {
	now := time.Now()
	loads := []store.RideLoad{{RideID: "kept:c1", ClientID: "c1", StartedAt: now.Add(-70 * 24 * time.Hour).UnixMilli(), Curve: []byte("[]"), Source: "measured", NP: 250, Seconds: 3600}}
	dl := riderDayLoads(loads, map[string]analysis.RideFacts{}, analysis.Model{OK: true, EFTP: 250}, 190, time.UTC, now)
	if len(dl.days) != 1 || dl.days[0].TSS != 100 {
		t.Fatalf("kept ride's load: %+v", dl.days)
	}
}
