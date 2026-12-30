package analysis

import (
	"math"
	"testing"
)

// toFailure is an interval ride (work/rest seconds at these watts) by a rider whose W′ recovers at
// `rate` times the model's, ridden until their W′ is gone (task failure), then 5 minutes easy; the
// work is raised 25 W at a time until the session fails within two hours.
func toFailure(cp, wp, rate, work, rest float64, workS, restS int) []float64 {
	for ; ; work += 25 {
		var p []float64
		w := wp
		for len(p) < 7200 {
			for k := range workS + restS {
				x := work
				if k >= workS {
					x = rest
				}
				next := w - (x - cp)
				if x <= cp {
					next = wp - (wp-w)*math.Exp(-rate*(cp-x)/wp)
				}
				if next < 0 {
					return append(p, repeat(100, 300)...)
				}
				w = min(next, wp)
				p = append(p, x)
			}
		}
	}
}

func TestRecoveryBound(t *testing.T) {
	const cp, wp = 250.0, 20000.0
	// Ridden to failure, the bound is the rider's own rate (a little under: the 1 % allowance,
	// which moves it more at slow rates, where the fit keeps the model's 1 anyway).
	for _, rate := range []float64{.6, 1, 2, 2.8} {
		for _, iv := range [][4]float64{{400, 150, 30, 30}, {350, 100, 60, 30}, {500, 200, 20, 40}} {
			b, ok := RecoveryBound(powered(toFailure(cp, wp, rate, iv[0], iv[1], int(iv[2]), int(iv[3]))), cp, wp)
			t.Logf("rate %v %v: bound %.3f", rate, iv, b)
			if !ok || b > rate*1.0001 || (rate >= 1 && b < rate*.9) {
				t.Fatalf("rate %v, %v: bound %v ok %v", rate, iv, b, ok)
			}
		}
	}
	// A rider stopping after a few intervals bounds it lower, or not at all: the floor, not the rate.
	full := toFailure(cp, wp, 2, 400, 150, 30, 30)
	whole, _ := RecoveryBound(powered(full), cp, wp)
	for _, n := range []int{240, 480} {
		if part, ok := RecoveryBound(powered(append(full[:n:n], repeat(100, 300)...)), cp, wp); ok && part >= whole*.95 {
			t.Fatalf("the first %d s: %v, the whole: %v", n, part, whole)
		}
	}
	// No bound: an easy ride, one effort to near empty (any rate holds it), one past W′ (the model
	// is off, not the rate), the keyboard.
	if _, ok := RecoveryBound(powered(append(repeat(350, 195), repeat(100, 300)...)), cp, wp); ok {
		t.Fatal("one effort to 500 J bounded the rate")
	}
	if _, ok := RecoveryBound(powered(repeat(200, 3600)), cp, wp); ok {
		t.Fatal("an easy ride bounded the rate")
	}
	if _, ok := RecoveryBound(powered(append(repeat(350, 260), repeat(100, 300)...)), cp, wp); ok {
		t.Fatal("26 kJ in one effort on a 20 kJ W′ bounded the rate")
	}
	kb := powered(full)
	kb.Src = string(make([]byte, len(full)))
	for i := range kb.Src {
		kb.Src = kb.Src[:i] + "k" + kb.Src[i+1:]
	}
	if _, ok := RecoveryBound(kb, cp, wp); ok {
		t.Fatal("keyboard watts bounded the rate")
	}
	// The ride's own analysis at the rider's rate: no breach; at the model's, one.
	if a := Analyze(powered(full), Options{CP: cp, WPrime: wp}); !a.WBal.Breach || a.WBal.Recovery != 1 {
		t.Fatalf("at the model's rate: %+v", a.WBal.Min)
	}
	at1 := Analyze(powered(full), Options{CP: cp, WPrime: wp})
	if a := Analyze(powered(full), Options{CP: cp, WPrime: wp, Recovery: 2}); a.WBal.Breach || a.WBal.Min > .02*wp || a.WBal.Recovery != 2 {
		t.Fatalf("at the rider's rate: min %v breach %v", a.WBal.Min, a.WBal.Breach)
	} else if a.WBal.MinSkiba != at1.WBal.Min || at1.WBal.MinSkiba != at1.WBal.Min {
		// Kept at any rate, the low at Skiba's own is there (what picks the rides that bound it).
		t.Fatalf("MinSkiba %v at rate 2, %v at 1; Skiba's low %v", a.WBal.MinSkiba, at1.WBal.MinSkiba, at1.WBal.Min)
	}
}

func TestFitRecovery(t *testing.T) {
	for _, c := range []struct {
		bounds []float64
		want   float64
	}{
		{nil, 1},
		{[]float64{2}, 1},              // one ride: not yet
		{[]float64{1.9, 2.1, .5}, 1.9}, // the median
		{[]float64{3, 2.4}, 2.4},       // two: the lower
		{[]float64{.6, .7}, 1},         // floors under the model's rate change nothing
		{[]float64{3, 3, 3}, RecoveryMax},
		// Two rides that lift it (efforts that don't fit together) against three at the rate.
		{[]float64{1.74, 1.63, 1.29, 1.29, 1.29}, 1.29},
		{[]float64{2.2, 1.8, 1.4, 1.2}, 1.4},
	} {
		if got := FitRecovery(c.bounds); got.R != c.want || got.Rides != len(c.bounds) {
			t.Fatalf("%v: %+v, want R %v", c.bounds, got, c.want)
		}
	}
	if got := FitRecovery([]float64{1.234, 2.345}); got.Bounds[0] != 2.35 || got.Bounds[1] != 1.23 {
		t.Fatalf("bounds %v, want highest first, to 2 places", got.Bounds)
	}
}

func TestScoreRecovery(t *testing.T) {
	// Five rides of a rider at 1.3 (one lifted): Skiba's rate has the four over 1 past empty; held
	// out, each against the median of the others (1.28 or 1.29), the lifted one and the two a hair
	// over it.
	got := ScoreRecovery([]float64{1.74, 1.31, 1.29, 1.28, .9})
	if got != (RecoveryScore{Rides: 5, Scored: 5, BreachSkiba: 4, BreachFitted: 3}) {
		t.Fatalf("%+v", got)
	}
	if got := ScoreRecovery([]float64{1.5, 1.4}); got.Scored != 0 {
		t.Fatalf("two rides can't hold one out: %+v", got)
	}
}

// The curve holds the durations people ask for: 20 minutes, half an hour, an hour.
func TestCurveHoldsWholeMinutes(t *testing.T) {
	ds := curveDurations(3700)
	has := map[int]bool{}
	for i, d := range ds {
		has[d] = true
		if i > 0 && d <= ds[i-1] {
			t.Fatalf("not rising at %d: %d after %d", i, d, ds[i-1])
		}
	}
	for _, d := range []int{60, 300, 600, 900, 1200, 1800, 2700, 3600} {
		if !has[d] {
			t.Fatalf("no %d s point", d)
		}
	}
	a := Analyze(powered(repeat(250, 3620)), Options{})
	if a.Curve[len(a.Curve)-1].S < 3600 {
		t.Fatalf("an hour ridden has no hour point: last %d", a.Curve[len(a.Curve)-1].S)
	}
}

// The W′ balance's lowest point is told in riding time: a pause isn't counted.
func TestWBalLowAtRidingTime(t *testing.T) {
	s := powered(append(repeat(150, 600), repeat(500, 120)...))
	for i := 600; i < len(s.T); i++ {
		s.T[i] += 20 * 60 * 1000 // a 20-minute pause before the effort
	}
	a := Analyze(s, Options{CP: 250, WPrime: 20000})
	if a.WBal.MinAt > 721 || a.WBal.MinAt < 718 {
		t.Fatalf("low at %v s, want about 719 (riding)", a.WBal.MinAt)
	}
}
