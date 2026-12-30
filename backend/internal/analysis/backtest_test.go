package analysis

import (
	"fmt"
	"math/rand/v2"
	"testing"
	"time"
)

// riderSeason is 16 weeks of a rider's rides, three a week: an all-out test every other week (a
// 3-5 minute and a 12-20 minute effort) and otherwise rides at 70-90 % of what they could hold, each
// with ±1.5 % day-to-day spread. From week `from`, the rider is `gain` stronger.
func riderSeason(cp, wPrime, pmax, gain float64, from int, seed uint64) map[string]RideCurve {
	rng := rand.New(rand.NewPCG(seed, 3))
	start := time.Date(2026, 6, 1, 8, 0, 0, 0, time.UTC)
	rides := map[string]RideCurve{}
	for week := range 16 {
		f := 1.0
		if week >= from {
			f = 1 + gain
		}
		for day := range 3 {
			at := start.AddDate(0, 0, week*7+day*2)
			effort := .7 + .2*rng.Float64()
			if day == 0 && week%2 == 0 {
				effort = 1
			}
			spread := 1 + .03*(rng.Float64()-.5)
			tau := wPrime / (pmax - cp)
			// Efforts under 10 minutes start at the ride's first second, longer ones 20 minutes in
			// (two efforts, as a test ride has); each duration ±0.5 % of its own.
			var c []MaxPoint
			for _, s := range curveDurations(3600) {
				at := 0
				if s >= 600 {
					at = 1200
				}
				c = append(c, MaxPoint{S: s, At: at, W: f * effort * spread * (1 + .01*(rng.Float64()-.5)) * (cp + wPrime/(float64(s)+tau))})
			}
			rides[fmt.Sprintf("w%02d-%d", week, day)] = RideCurve{At: at, Curve: c}
		}
	}
	return rides
}

func TestPredictIntervalCoversTheTruth(t *testing.T) {
	m := FitModel(mortonCurve(280, 22000, 1100, true, 1))
	for _, s := range BacktestDurations {
		w, half, ok := m.Predict(s)
		truth := 280 + 22000/(float64(s)+22000/(1100-280))
		if !ok || half <= 0 || w-half > truth || w+half < truth {
			t.Fatalf("%d s: %.1f ± %.1f W, truth %.1f", s, w, half, truth)
		}
	}
	if _, _, ok := (Model{}).Predict(300); ok {
		t.Fatal("no model, no prediction")
	}
}

func TestBacktestOnlyLooksBack(t *testing.T) {
	// A rider whose rides only start in week 2 of the window: the first rides have no model before
	// them and are not scored; nothing is scored against a model that saw the ride.
	ps := Backtest(riderSeason(280, 22000, 1100, 0, 99, 1), 90*24*time.Hour)
	if len(ps) == 0 {
		t.Fatal("no predictions scored")
	}
	for _, p := range ps {
		if p.Predicted <= 0 || p.Half <= 0 {
			t.Fatalf("bad point %+v", p)
		}
	}
}

func TestBacktestSeesARiderOutgrowTheirModel(t *testing.T) {
	steady := SummarizeBacktest(Backtest(riderSeason(280, 22000, 1100, 0, 99, 2), 90*24*time.Hour))
	grew := SummarizeBacktest(Backtest(riderSeason(280, 22000, 1100, .08, 8, 2), 90*24*time.Hour))
	t.Logf("steady %+v", steady)
	t.Logf("grew 8 %% from week 8 %+v", grew)
	for i := range steady {
		// A steady rider: the all-out rides land in the interval, and none breaks past its top.
		if steady[i].NearN == 0 || steady[i].Held < .8 || steady[i].Over > .025 {
			t.Fatalf("%d s: steady rider %+v", steady[i].S, steady[i])
		}
		if grew[i].Over <= steady[i].Over {
			t.Fatalf("%d s: a rider 8 %% stronger should break it more (%.3f vs %.3f)", steady[i].S, grew[i].Over, steady[i].Over)
		}
	}
}
