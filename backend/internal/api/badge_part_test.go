package api

import (
	"bytes"
	"compress/gzip"
	"context"
	"encoding/json"
	"fmt"
	"math"
	"testing"
	"time"

	"openpack/backend/internal/plans"
	"openpack/backend/internal/progress"
)

// secondsRide is a ride of n seconds as the game uploads it (its summary and its seconds), each
// second as `at` gives it: its power's source ('t' trainer, 'k' keyboard), the physics' power, the
// speed (m/s) and the rise into it (m).
func secondsRide(id string, n int, at func(i int) (src byte, sp, v, rise float64)) (map[string]any, []byte) {
	d, alt, v, p, sp := make([]float64, n), make([]float64, n), make([]float64, n), make([]any, n), make([]float64, n)
	t, src := make([]float64, n), make([]byte, n)
	var climb float64
	for i := range n {
		var rise float64
		src[i], sp[i], v[i], rise = at(i)
		t[i] = float64(i * 1000)
		if src[i] == 't' {
			p[i] = sp[i]
		}
		if i > 0 {
			d[i], alt[i] = d[i-1]+v[i], alt[i-1]+rise
			climb += max(0, rise)
		}
	}
	col := func(x float64) []float64 {
		c := make([]float64, n)
		for i := range c {
			c[i] = x
		}
		return c
	}
	doc, _ := json.Marshal(map[string]any{
		"version": 1,
		"meta":    map[string]any{"weightKg": 75, "bikeKg": 8, "cdA": 0.32, "eta": 0.97, "rho": 1.225, "ftp": 260, "hrMax": 185, "map": "summit_road", "routeLength": 1e6, "closed": false, "estimated": false},
		"t":       t, "d": d, "s": d, "alt": alt, "v": v, "p": p, "sp": sp, "c": col(90), "hr": col(140), "g": col(0),
		"w": col(0), "cr": col(.004), "dr": col(0), "src": string(src), "ev": [][]any{{0, "start"}},
	})
	var gz bytes.Buffer
	zw := gzip.NewWriter(&gz)
	zw.Write(doc)
	zw.Close()
	summary := map[string]any{"clientId": id, "routeKey": "summit_road", "routeName": "Summit Road", "startedAt": time.Now().Add(-3 * time.Hour).UnixMilli(),
		"movingSeconds": n - 1, "distanceMeters": d[n-1], "climbMeters": climb, "energyKilojoules": 700, "laps": 1}
	return summary, gz.Bytes()
}

// summitRide is a ride of n seconds on a trainer at 9 m/s on the flat, but seconds [from, to)
// climbing a 12.5 % road at 5 m/s (0.625 m a second) with their power from `climb` ('k' keyboard,
// 't' trainer), then on the flat at the top.
func summitRide(id string, n, from, to int, climb byte) (map[string]any, []byte) {
	return secondsRide(id, n, func(i int) (byte, float64, float64, float64) {
		if i >= from && i < to {
			return climb, 300, 5, .625
		}
		return 't', 250, 9, 0
	})
}

// The badges count measured riding only (the owner, 2026-10-04): a ride 90 % measured counts, but
// only its seconds on the trainer go into the badges' sums. Summit Road with its 150 m climb on the
// keyboard (8 % of the ride) and the flat on the trainer used to add the whole climb.
func TestBadgesTakeAMeasuredRidesMeasuredSecondsOnly(t *testing.T) {
	e := newEnv(t, plans.Free)
	badge := func(userID string) progress.Ridden {
		t.Helper()
		tot, err := e.store.Totals(context.Background(), userID)
		if err != nil {
			t.Fatal(err)
		}
		return tot.Badge
	}
	same := func(what string, got, want progress.Ridden) {
		t.Helper()
		if got.Rides != want.Rides || got.MovingS != want.MovingS || math.Abs(got.DistanceM-want.DistanceM) > .01 || math.Abs(got.ClimbM-want.ClimbM) > .01 {
			t.Errorf("%s: badge sums %d rides, %d s, %.2f m, %.2f m climbed; want %d, %d s, %.2f m, %.2f m",
				what, got.Rides, got.MovingS, got.DistanceM, got.ClimbM, want.Rides, want.MovingS, want.DistanceM, want.ClimbM)
		}
	}

	// 3,000 s, the climb's 240 on the keyboard (92 % measured): the 2,759 s and 24,831 m on the
	// trainer count, the climb's 240 s, 1,200 m and 150 m don't; the ride's own totals stay whole.
	ana := e.rider()
	a := ana.signIn("ana@example.com", "Ana")
	summary, stream := summitRide("summit", 3000, 1380, 1620, 'k')
	st, out := ana.uploadRideStream(summary, fitFile(64), stream)
	if st != 200 {
		t.Fatalf("save: %d %v", st, out)
	}
	same("92 % measured, the climb on the keyboard", badge(a.ID), progress.Ridden{Rides: 1, MovingS: 2759, DistanceM: 24831, ClimbM: 0})
	if r := out["ride"].(map[string]any); r["climbMeters"] != 150.0 || r["distanceMeters"] != 26031.0 || r["movingSeconds"] != 2999.0 {
		t.Errorf("the ride's own totals: %v", r)
	}
	if tot, _ := e.store.Totals(context.Background(), a.ID); tot.Rides != 1 || tot.ClimbM != 150 || tot.DistanceM != 26031 || tot.MovingS != 2999 {
		t.Errorf("lifetime totals %+v, want the whole ride", tot)
	}

	// The same ride all on the trainer: all of it (as before).
	ben := e.rider()
	b := ben.signIn("ben@example.com", "Ben")
	summary, stream = summitRide("summit", 3000, 1380, 1620, 't')
	if st, out := ben.uploadRideStream(summary, fitFile(64), stream); st != 200 {
		t.Fatalf("save: %d %v", st, out)
	}
	same("all measured", badge(b.ID), progress.Ridden{Rides: 1, MovingS: 2999, DistanceM: 26031, ClimbM: 150})

	// 400 of 3,000 s on the keyboard (87 % measured): not a measured ride, nothing (as before).
	cy := e.rider()
	c := cy.signIn("cy@example.com", "Cy")
	summary, stream = summitRide("summit", 3000, 1000, 1400, 'k')
	if st, out := cy.uploadRideStream(summary, fitFile(64), stream); st != 200 {
		t.Fatalf("save: %d %v", st, out)
	}
	same("87 % measured", badge(c.ID), progress.Ridden{})

	// A ride saved as it goes on: at 2,500 s (90.4 % measured), then at 3,000 s. The sums move by the
	// difference of the measured parts (2,259 s then 2,759 s), after a trainer ride of Dee's.
	dee := e.rider()
	dd := dee.signIn("dee@example.com", "Dee")
	summary, stream = summitRide("flat", 600, 0, 0, 'k')
	if st, out := dee.uploadRideStream(summary, fitFile(64), stream); st != 200 {
		t.Fatalf("save: %d %v", st, out)
	}
	flat := progress.Ridden{Rides: 1, MovingS: 599, DistanceM: 5391}
	same("a flat trainer ride", badge(dd.ID), flat)
	summary, stream = summitRide("summit", 2500, 1380, 1620, 'k')
	if st, out := dee.uploadRideStream(summary, fitFile(64), stream); st != 200 {
		t.Fatalf("save: %d %v", st, out)
	}
	same("saved at 2,500 s", badge(dd.ID), progress.Ridden{Rides: 2, MovingS: 599 + 2259, DistanceM: 5391 + 20331})
	summary, stream = summitRide("summit", 3000, 1380, 1620, 'k')
	if st, out := dee.uploadRideStream(summary, fitFile(64), stream); st != 200 {
		t.Fatalf("save: %d %v", st, out)
	}
	whole := progress.Ridden{Rides: 2, MovingS: 599 + 2759, DistanceM: 5391 + 24831}
	same("saved again at 3,000 s", badge(dd.ID), whole)
	// Saved once more without its seconds (the server busy): it keeps the measured part judged.
	if st, out := dee.uploadRide(summary, fitFile(64)); st != 200 {
		t.Fatalf("save: %d %v", st, out)
	}
	same("kept without its seconds", badge(dd.ID), whole)
	// Its seconds then show 400 of them on the keyboard: the ride's part comes back out.
	summary, stream = summitRide("summit", 3000, 1000, 1400, 'k')
	if st, out := dee.uploadRideStream(summary, fitFile(64), stream); st != 200 {
		t.Fatalf("save: %d %v", st, out)
	}
	same("turned to the keyboard", badge(dd.ID), flat)
}

// A measured ride with some keyboard whose final save comes without its seconds (the server busy)
// still goes to the rider's apps unless it grew past a tenth more than the time its seconds last
// judged (the badges' part, its measured seconds, is less than that time).
func TestAMixedRideSavedWithoutItsSecondsStillGoesToTheApps(t *testing.T) {
	final := func(name string, judged, last map[string]any, stream []byte, want float64) {
		t.Helper()
		f := &fakeApps{intervalsKey: "secret-key-123"}
		e, _ := appsEnv(t, f)
		r := e.rider()
		r.signIn("ana@example.com", "Ana")
		r.do("PUT", "/api/v1/me/connections/intervals", map[string]string{"athleteId": "i42", "apiKey": "secret-key-123"}, nil)
		if st, out := r.uploadRideStream(judged, fitFile(30), stream); st != 200 || out["analysis"] != true {
			t.Fatalf("%s: save with its seconds: %d %v", name, st, out)
		}
		if st, out := r.uploadRideFinalStream(last, fitFile(30), nil); st != 200 || out["uploadsQueued"] != want {
			t.Errorf("%s: final save without its seconds: %d, %v queued, want %v", name, st, out["uploadsQueued"], want)
		}
	}
	// Summit Road judged at 2,749 s (91 % measured, the climb on the keyboard), then 5 % and 10.9 %
	// longer: sent; 12.7 % longer: partial, as before.
	judged, stream := summitRide("summit", 2750, 1380, 1620, 'k')
	for _, c := range []struct {
		n    int
		want float64
	}{{2750, 1}, {2887, 1}, {3050, 1}, {3100, 0}} {
		last, _ := summitRide("summit", c.n, 1380, 1620, 'k')
		final(fmt.Sprintf("summit judged at 2,749 s, final at %d s", c.n-1), judged, last, stream, c.want)
	}
	// 3,000 s on the trainer but 250 s pedalled and 350 s coasted on the keyboard (90.6 % of the
	// pedalled seconds measured, 2,399 s of the moving time): sent.
	coast := func(i int) (byte, float64, float64, float64) {
		switch {
		case i >= 2000 && i < 2250:
			return 'k', 300, 9, .5
		case i >= 2250 && i < 2600:
			return 'k', 0, 12, -.5
		}
		return 't', 250, 9, 0
	}
	judged, stream = secondsRide("coast", 3000, coast)
	final("coasting on the keyboard", judged, judged, stream, 1)
	// An hour's climb on the trainer, then 30 min coasting down on the keyboard (all its pedalling
	// measured, two thirds of its time): sent.
	descent := func(i int) (byte, float64, float64, float64) {
		if i >= 3600 {
			return 'k', 0, 15, -.6
		}
		return 't', 280, 4, .32
	}
	judged, stream = secondsRide("descent", 5400, descent)
	final("down on the keyboard", judged, judged, stream, 1)
}
