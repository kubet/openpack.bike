package analysis

import (
	"maps"
	"math"
	"math/rand/v2"
	"slices"
	"strings"
	"testing"
	"time"
)

// mortonCurve is a best curve from Morton's model with ±0.5 % noise, the durations a ride's curve
// has. split puts efforts under 5 minutes in ride "a" and the rest in ride "b"; otherwise every
// point is one ride's windows all starting at the same sample (one effort).
func mortonCurve(cp, wPrime, pmax float64, split bool, seed uint64) []CurvePoint {
	rng := rand.New(rand.NewPCG(seed, 7))
	tau := wPrime / (pmax - cp)
	day := time.Date(2026, 9, 1, 9, 0, 0, 0, time.UTC)
	var out []CurvePoint
	for _, s := range curveDurations(1800) {
		w := (cp + wPrime/(float64(s)+tau)) * (1 + 0.01*(rng.Float64()-0.5))
		p := CurvePoint{S: s, W: w, Ride: "a", At: day, Start: 100}
		if split && s >= 300 {
			p.Ride, p.At = "b", day.AddDate(0, 0, 3)
		}
		out = append(out, p)
	}
	return out
}

func TestFitModelRecoversMorton(t *testing.T) {
	cases := []struct{ cp, wPrime, pmax float64 }{
		{280, 22000, 1100},
		{210, 14000, 800},
		{340, 30000, 1500},
	}
	for i, c := range cases {
		m := FitModel(mortonCurve(c.cp, c.wPrime, c.pmax, true, uint64(i)))
		t.Logf("%+v → CP %v ± %v, W′ %v ± %v, Pmax %v, eFTP %v", c, m.CP, m.CPSEE, m.WPrime, m.WPrimeSEE, m.Pmax, m.EFTP)
		if !m.OK || m.Need != "" {
			t.Errorf("%+v: not ok (%q)", c, m.Need)
		}
		tau := c.wPrime / (c.pmax - c.cp)
		for _, q := range []struct {
			name      string
			got, want float64
		}{{"CP", m.CP, c.cp}, {"W′", m.WPrime, c.wPrime}, {"Pmax", m.Pmax, c.pmax}} {
			if !near(q.got, q.want, 0.02*q.want) {
				t.Errorf("%+v: %s %v, want %v ± 2 %%", c, q.name, q.got, q.want)
			}
		}
		// eFTP: 95 % of the 20-minute power (not the model's hour, about 1 % higher here).
		if want := 0.95 * (c.cp + c.wPrime/(1200+tau)); !near(m.EFTP, want, 0.004*want) || m.EFTPHalf <= 0 || m.EFTPHalf > 0.08*want {
			t.Errorf("%+v: eFTP %v ± %v, want %v ± 0.4 %% with an interval", c, m.EFTP, m.EFTPHalf, want)
		}
	}
}

// A model from efforts of 2-10 minutes is fitted, but its 20-minute power would be a guess: no eFTP.
func TestFitModelNoFTPWithoutALongEffort(t *testing.T) {
	var best []CurvePoint
	for _, p := range mortonCurve(280, 22000, 1100, true, 5) {
		if p.S < ftpLongS {
			best = append(best, p)
		}
	}
	if m := FitModel(best); !m.OK || m.EFTP != 0 || m.EFTPHalf != 0 {
		t.Fatalf("ok %v, eFTP %v ± %v from efforts under %d s", m.OK, m.EFTP, m.EFTPHalf, ftpLongS)
	}
}

func TestFitModelDropsEffortsThatWerentAllOut(t *testing.T) {
	best := mortonCurve(280, 22000, 1100, true, 9)
	for i := range best {
		if best[i].S >= 700 && best[i].S <= 900 {
			best[i].W *= 0.85
		}
	}
	m := FitModel(best)
	if !m.OK || !near(m.CP, 280, 5.6) || !near(m.WPrime, 22000, 440) {
		t.Fatalf("CP %v, W′ %v, ok %v", m.CP, m.WPrime, m.OK)
	}
	for _, p := range m.Points {
		if p.S >= 700 && p.S <= 900 {
			t.Fatalf("a %d s point 15 %% under the model was kept", p.S)
		}
	}
}

func TestFitModelNeedsTwoEfforts(t *testing.T) {
	m := FitModel(mortonCurve(280, 22000, 1100, false, 3))
	if m.OK || m.Need == "" {
		t.Fatalf("one effort gave a model: %+v", m)
	}
	if m := FitModel(nil); m.OK || m.Need != "Ride all-out for 3–5 minutes and for 12–20 minutes to fit your model." {
		t.Fatalf("no data: %+v", m)
	}
}

func TestBestCurveKeepsEachDurationsBestRide(t *testing.T) {
	early, late := time.Date(2026, 9, 1, 0, 0, 0, 0, time.UTC), time.Date(2026, 9, 8, 0, 0, 0, 0, time.UTC)
	curves := map[string]RideCurve{
		"r1": {At: early, Curve: []MaxPoint{{S: 1, W: 900, At: 10}, {S: 5, W: 700, At: 10}, {S: 60, W: 400, At: 5}}},
		"r2": {At: late, Curve: []MaxPoint{{S: 1, W: 950, At: 3}, {S: 5, W: 700, At: 4}, {S: 300, W: 320, At: 50}}},
	}
	got := BestCurve(curves)
	want := []CurvePoint{
		{S: 1, W: 950, Ride: "r2", At: late, Start: 3},
		{S: 5, W: 700, Ride: "r1", At: early, Start: 10}, // a tie: the earlier ride set it first
		{S: 60, W: 400, Ride: "r1", At: early, Start: 5},
		{S: 300, W: 320, Ride: "r2", At: late, Start: 50},
	}
	if len(got) != len(want) {
		t.Fatalf("%+v", got)
	}
	for i := range want {
		if got[i] != want[i] {
			t.Errorf("%d: %+v, want %+v", i, got[i], want[i])
		}
	}
}

// Real best curves come from a few hard efforts inside easier riding: between the efforts' own
// durations the curve is a hard effort diluted by easy seconds, well under what the rider could
// do. The model is fitted to the maximal efforts alone (the upper hull of work against time), so
// those diluted points don't drag W′ down.
func TestFitModelUsesOnlyMaximalEfforts(t *testing.T) {
	const cp, wPrime, pmax = 280.0, 20000.0, 1100.0
	allOut := func(s float64) float64 { return cp + wPrime/(s+wPrime/(pmax-cp)) }
	rideWith := func(blocks ...[2]float64) []MaxPoint { // [start s, length s]
		n := 3600
		power := make(Column, n)
		for i := range power {
			power[i] = 210
		}
		for _, b := range blocks {
			for i := int(b[0]); i < int(b[0]+b[1]); i++ {
				power[i] = allOut(b[1])
				// A sprint fades as a real one does: its first d seconds average the rider's limit for d.
				if d := float64(i - int(b[0]) + 1); b[1] <= 10 {
					power[i] = d*allOut(d) - (d-1)*allOut(max(d-1, 1e-9))
				}
			}
		}
		s := Stream{Version: 1, Meta: Meta{WeightKg: 72, BikeKg: 8, CdA: 0.32, Eta: 0.97, Rho: 1.225}, Src: strings.Repeat("t", n)}
		for _, c := range []*Column{&s.T, &s.D, &s.S, &s.Alt, &s.V, &s.Cad, &s.HR, &s.Grade, &s.Wind, &s.Crr, &s.Draft, &s.Target} {
			*c = make(Column, n)
		}
		for i := range n {
			s.T[i], s.D[i], s.S[i], s.V[i], s.Crr[i] = float64(i*1000), float64(i)*9, float64(i)*9, 9, 0.004
			s.Cad[i], s.HR[i], s.Target[i] = math.NaN(), math.NaN(), math.NaN()
		}
		s.P, s.SP = power, slices.Clone(power)
		return Analyze(s, Options{}).Curve
	}
	day := time.Date(2026, 9, 1, 9, 0, 0, 0, time.UTC)
	curves := map[string]RideCurve{
		"a": {At: day, Curve: rideWith([2]float64{600, 180}, [2]float64{1500, 720})},
		"b": {At: day.AddDate(0, 0, 3), Curve: rideWith([2]float64{600, 300}, [2]float64{1500, 1200})},
		"c": {At: day.AddDate(0, 0, 6), Curve: rideWith([2]float64{300, 10}, [2]float64{900, 240}, [2]float64{1800, 600})},
	}
	m := FitModel(BestCurve(curves))
	if !m.OK || math.Abs(m.CP-cp)/cp > 0.02 || math.Abs(m.WPrime-wPrime)/wPrime > 0.06 || math.Abs(m.Pmax-pmax)/pmax > 0.05 {
		t.Fatalf("model = CP %.1f, W′ %.0f, Pmax %.0f, ok %v (%s); want %v, %v, %v", m.CP, m.WPrime, m.Pmax, m.OK, m.Need, cp, wPrime, pmax)
	}
}

// rideOf is a ride's own curve from blocks of {seconds, watts}; watts < 0 is all-out for the
// block's length on Morton's model (CP 250 W, W′ 20 kJ, Pmax 1000 W).
func rideOf(blocks [][2]float64) []MaxPoint {
	at := func(s float64) float64 { return 250 + 20000/(s+20000.0/750) }
	var p []float64
	for _, b := range blocks {
		w := b[1]
		if w < 0 {
			w = at(b[0])
		}
		for range int(b[0]) {
			p = append(p, w)
		}
	}
	pre := make([]float64, len(p)+1)
	for i, x := range p {
		pre[i+1] = pre[i] + x
	}
	return meanMax{pre: pre, runs: [][2]int{{0, len(p)}}, longest: len(p)}.curve()
}

func curvesOf(rides map[string][][2]float64) map[string]RideCurve {
	day, out := time.Date(2026, 9, 1, 9, 0, 0, 0, time.UTC), map[string]RideCurve{}
	for id, blocks := range rides {
		out[id] = RideCurve{At: day, Curve: rideOf(blocks)}
		day = day.AddDate(0, 0, 1)
	}
	return out
}

// An 8-minute effort and 30 easy minutes is no 12- or 20-minute effort: its windows that long are
// tails, left out of the fit (the power profile keeps them), so no FTP is offered from them; the
// 2-6 minute efforts still fit CP and W′. (Fitted with them, the FTP read 234 W for a rider of 253.)
func TestFitModelLeavesOutTails(t *testing.T) {
	curves := curvesOf(map[string][][2]float64{
		"a": {{600, 150}, {180, -1}, {900, 150}, {300, -1}, {1620, 150}},
		"b": {{600, 150}, {120, -1}, {900, 150}, {360, -1}, {1620, 150}},
		"c": {{600, 150}, {480, -1}, {1800, 200}},
	})
	shown, fitted := BestCurve(curves), FitCurve(curves)
	at := func(ps []CurvePoint, s int) (CurvePoint, bool) {
		i := slices.IndexFunc(ps, func(p CurvePoint) bool { return p.S == s })
		if i < 0 {
			return CurvePoint{}, false
		}
		return ps[i], true
	}
	if p, ok := at(shown, 1200); !ok || p.Ride != "c" {
		t.Fatalf("the power profile lost the 20-minute best: %+v", p)
	}
	if p, ok := at(fitted, 1200); ok && p.Ride == "c" {
		t.Fatalf("ride c's tail fitted at 20 minutes: %+v", p)
	}
	m := FitModel(fitted)
	if i := slices.IndexFunc(m.Points, func(p CurvePoint) bool { return p.S >= ftpLongS }); !m.OK || m.EFTP != 0 || !near(m.CP, 250, 10) || i >= 0 {
		t.Fatalf("ok %v, CP %v, eFTP %v ± %v from no 12-minute effort (fitted %+v)", m.OK, m.CP, m.EFTP, m.EFTPHalf, m.Points)
	}
}

// A 20-minute effort ridden fast at first (8 minutes 6 % over, the rest under) is one effort, not a
// tail: the FTP comes from it, near the rider's. No ride has a sprint (intervals alone, as in ERG):
// the best seconds are an interval's, and the model holds without them.
func TestFitModelKeepsAPacedEffortWithoutASprint(t *testing.T) {
	w20 := 250 + 20000/(1200+20000.0/750)
	curves := curvesOf(map[string][][2]float64{
		"a": {{600, 150}, {180, -1}, {900, 150}, {300, -1}, {1620, 150}},
		"b": {{600, 150}, {120, -1}, {900, 150}, {360, -1}, {1620, 150}},
		"c": {{600, 150}, {480, 1.06 * w20}, {720, (1200*w20 - 480*1.06*w20) / 720}, {1200, 150}},
	})
	m := FitModel(FitCurve(curves))
	if want := 0.95 * w20; !m.OK || !near(m.EFTP, want, 0.01*want) || !near(m.CP, 250, 2.5) || !near(m.WPrime, 20000, 2000) {
		t.Fatalf("ok %v %q, CP %v, W′ %v, eFTP %v ± %v, want %v ± 1 %%", m.OK, m.Need, m.CP, m.WPrime, m.EFTP, m.EFTPHalf, want)
	}
}

// noisyRide is rideOf with each second ±7 % (seeded): an all-out block holds its mean, its best
// seconds run over it, as on a trainer.
func noisyRide(blocks [][2]float64, seed uint64) []MaxPoint {
	rng := rand.New(rand.NewPCG(seed, 11))
	at := func(s float64) float64 { return 250 + 20000/(s+20000.0/750) }
	var p []float64
	for _, b := range blocks {
		w := b[1]
		if w < 0 {
			w = at(b[0])
		}
		for range int(b[0]) {
			p = append(p, w*(1+0.14*(rng.Float64()-0.5)))
		}
	}
	pre := make([]float64, len(p)+1)
	for i, x := range p {
		pre[i+1] = pre[i] + x
	}
	return meanMax{pre: pre, runs: [][2]int{{0, len(p)}}, longest: len(p)}.curve()
}

// ERG intervals and no sprint, with second-to-second noise (40 riders' worth): no 1–10 s point is a
// sprint, so τ is a usual rider's, not the noise's pick at the search's edge (W′ came out 40 % high
// on these, 60 % on a review's), and the Sprint isn't claimed.
func TestFitModelWithoutASprintHoldsW(t *testing.T) {
	day, mean, cp := time.Date(2026, 9, 1, 9, 0, 0, 0, time.UTC), 0.0, 0.0
	for seed := uint64(1); seed <= 40; seed++ {
		m := FitModel(FitCurve(map[string]RideCurve{
			"a": {At: day, Curve: noisyRide([][2]float64{{600, 150}, {180, -1}, {900, 150}, {300, -1}, {1620, 150}}, seed*3)},
			"b": {At: day.AddDate(0, 0, 1), Curve: noisyRide([][2]float64{{600, 150}, {120, -1}, {900, 150}, {360, -1}, {1620, 150}}, seed*3+1)},
			"c": {At: day.AddDate(0, 0, 2), Curve: noisyRide([][2]float64{{600, 150}, {720, -1}, {1800, 150}}, seed*3+2)},
		}))
		if !m.OK || m.PmaxFitted || !near(m.CP, 250, 15) {
			t.Fatalf("seed %d: ok %v, sprint fitted %v, CP %v", seed, m.OK, m.PmaxFitted, m.CP)
		}
		mean += (m.WPrime - 20000) / 20000 / 40
		cp += (m.CP - 250) / 250 / 40
	}
	if math.Abs(mean) > .15 || math.Abs(cp) > .04 {
		t.Fatalf("W′ %+.0f %% off on average (rider 20 kJ), CP %+.1f %%", mean*100, cp*100)
	}
}

// A 12-minute all-out effort (the curve has 703, 717, 731 s; no 720) gives the FTP; a long window of
// two efforts and riding between doesn't (it read 3 % low).
func TestFitModelFTPFromTwelveMinutesNotFromMixedEfforts(t *testing.T) {
	w := func(s float64) float64 { return 250 + 20000/(s+20000.0/750) }
	short := map[string][][2]float64{
		"a": {{600, 150}, {180, -1}, {900, 150}, {300, -1}, {1620, 150}},
		"b": {{600, 150}, {120, -1}, {900, 150}, {360, -1}, {1620, 150}},
	}
	twelve := maps.Clone(short)
	twelve["c"] = [][2]float64{{600, 150}, {720, -1}, {1800, 150}}
	if m, want := FitModel(FitCurve(curvesOf(twelve))), 0.95*w(1200); !m.OK || !near(m.EFTP, want, 0.03*want) {
		t.Fatalf("12 minutes all-out: ok %v, eFTP %v, want %v ± 3 %%", m.OK, m.EFTP, want)
	}
	// Best curves ending at 703-746 s: spaced, the fit kept 703 or 717 s and the FTP was missed.
	for _, top := range []int{703, 717, 731, 746} {
		var ps []CurvePoint
		for _, p := range mortonCurve(280, 22000, 1100, true, 2) {
			if p.S <= top {
				ps = append(ps, p)
			}
		}
		if m := FitModel(ps); !m.OK || m.EFTP == 0 {
			t.Fatalf("a best curve to %d s: ok %v, no FTP", top, m.OK)
		}
	}
	// Five minutes all-out, five at tempo, five hard again: 98 % of the rider's 15 minutes, but two
	// efforts, not one (its tempo 78 % of its best part).
	mixed := maps.Clone(short)
	mixed["c"] = [][2]float64{{600, 150}, {300, -1}, {300, 200}, {300, 285}, {1500, 150}}
	if m := FitModel(FitCurve(curvesOf(mixed))); !m.OK || m.EFTP != 0 {
		t.Fatalf("two efforts and tempo: ok %v, eFTP %v ± %v", m.OK, m.EFTP, m.EFTPHalf)
	}
}

// A dip of a few seconds in an effort isn't easy riding: a window holding one is even; eight minutes
// hard and twelve easy is a tail.
func TestEvennessNeedsARealStretch(t *testing.T) {
	ride := []MaxPoint{{S: 400, W: 290, At: 600}, {S: 800, W: 274, At: 600}, {S: 814, W: 270, At: 600}}
	if e := evenness(ride[2], ride); e < evenRatio {
		t.Fatalf("814 s at 270 W with a 14 s dip: evenness %v", e)
	}
	if e := evenness(MaxPoint{S: 1200, W: 236, At: 0}, []MaxPoint{{S: 480, W: 290, At: 0}, {S: 1200, W: 236, At: 0}}); e >= tailRatio {
		t.Fatalf("8 hard + 12 easy minutes: evenness %v", e)
	}
}

// A sprinter's τ under 5 s (W′ 6 kJ, a 2000 W sprint, CP 350 W: 3.6 s): their sprint is theirs.
func TestFitModelKeepsABigSprint(t *testing.T) {
	m := FitModel(mortonCurve(350, 6000, 2000, true, 4))
	if !m.OK || !m.PmaxFitted || !near(m.Pmax, 2000, 200) {
		t.Fatalf("ok %v, sprint %v (%v), want 2000 ± 10 %%", m.OK, m.Pmax, m.PmaxFitted)
	}
}

// CP's and W′'s 95 % ranges hold the days' spread over the efforts the fit stands on, not the fit's
// error alone; and the efforts are counted as efforts: two rides' windows that all overlap are two,
// however many durations they give.
func TestModelRangesHoldTheDaysAndCountEfforts(t *testing.T) {
	m := FitModel(mortonCurve(280, 22000, 1100, true, 1))
	if !m.OK {
		t.Fatalf("not ok: %q", m.Need)
	}
	cp, wp := m.DaySpread()
	if m.CPHalf < 1.96*cp-.1 || m.WPrimeHalf < 1.96*wp-1 || cp <= 0 {
		t.Fatalf("CP ± %v (days' spread %.1f), W′ ± %v (%.0f)", m.CPHalf, cp, m.WPrimeHalf, wp)
	}
	if m.Efforts != 2 || len(m.Points) <= 2 {
		t.Fatalf("%d efforts from %d durations, want 2 (two rides, one window each)", m.Efforts, len(m.Points))
	}
}
