package analysis

import (
	"encoding/json"
	"math"
	"slices"
	"strings"
	"testing"
	"time"
)

// A 6-hour ride (21,600 samples) with two pauses parses and analyses well under a second.
func TestAnalyzeSixHoursIsFast(t *testing.T) {
	s, _ := simulate(21599, true)
	for _, at := range []int{5000, 12000} {
		for i := at; i < len(s.T); i++ {
			s.T[i] += 120000
		}
	}
	doc, err := json.Marshal(s)
	if err != nil {
		t.Fatal(err)
	}
	start := time.Now()
	parsed, err := ParseStream(doc)
	parse := time.Since(start)
	if err != nil {
		t.Fatal(err)
	}
	start = time.Now()
	a := Analyze(parsed, Options{CP: 260, WPrime: 20000, Now: time.Now()})
	took := time.Since(start)
	out, err := json.Marshal(a)
	if err != nil {
		t.Fatal(err)
	}
	t.Logf("6 h ride: parse %v, analyse %v; %d KB of stream JSON, %d KB of analysis", parse, took, len(doc)/1024, len(out)/1024)
	if took > 1500*time.Millisecond {
		t.Fatalf("analysis took %v, want under 1.5 s", took)
	}
	if a.Summary.ElapsedS != 21599+240 || a.Quality.GapSeconds != 240 || len(a.Series.D) > 600 || len(a.WBal.Series) > 600 {
		t.Fatalf("elapsed %v, gaps %v, %d series points", a.Summary.ElapsedS, a.Quality.GapSeconds, len(a.Series.D))
	}
	// The longest unpaused stretch is 9,600 s, so the curve stops there, and an hour's effort exists.
	if last := a.Curve[len(a.Curve)-1]; last.S > 9600 || last.S < 9400 || len(a.Efforts) != 5 {
		t.Fatalf("curve ends at %d s, %d efforts", last.S, len(a.Efforts))
	}
	for _, col := range [][]Num{a.Series.Alt, a.Series.P, a.Series.HR, a.Series.V, a.Series.WBal, a.Series.Draft} {
		if len(col) != len(a.Series.D) {
			t.Fatal("series columns differ in length")
		}
	}
}

// Rides too short or too odd for most numbers still analyse, and always encode as JSON.
func TestAnalyzeEdgeCases(t *testing.T) {
	still := newStream(120)
	for i := range still.D {
		still.D[i], still.V[i] = 0, 0
	}
	cases := map[string]Stream{
		"one sample":       powered([]float64{200}),
		"two samples":      powered([]float64{200, 210}),
		"standing still":   still,
		"no power at all":  powered(repeat(0, 300)),
		"all dropouts":     powered(repeat(math.NaN(), 300)),
		"a 10 minute ride": powered(repeat(180, 600)),
	}
	for name, s := range cases {
		a := Analyze(s, Options{Now: time.Unix(1_800_000_000, 0)})
		if _, err := json.Marshal(a); err != nil {
			t.Errorf("%s: %v", name, err)
		}
		if a.Version != AlgoVersion || a.AnalyzedAt != 1_800_000_000_000 || a.Quality.Samples != len(s.T) {
			t.Errorf("%s: %+v", name, a)
		}
	}
	if src := Analyze(cases["no power at all"], Options{}).Summary.Power.Source; src != "none" {
		t.Errorf("a ride with no power is %q", src)
	}
}

func TestDecoupling(t *testing.T) {
	// Two hours at 175 W (IF 0.7) with heart rate drifting from 130 to 139 bpm.
	n := 7200
	s := powered(repeat(175, n))
	for i := range n {
		s.HR[i] = 130 + 9*float64(i)/float64(n)
	}
	// Friel: power per beat in the first half of the moving time after 10 minutes against the second.
	var h [2]float64
	var c [2]int
	for i := 601; i < n; i++ {
		half := 0
		if float64(i-600) > float64(n-1-600)/2 {
			half = 1
		}
		h[half] += s.HR[i]
		c[half]++
	}
	first, second := 175/(h[0]/float64(c[0])), 175/(h[1]/float64(c[1]))
	want := (first - second) / first * 100
	d := Analyze(s, Options{}).Summary.HR.Decoupling
	if d == nil || !d.Applies || !near(d.Pct, want, 0.05) {
		t.Fatalf("decoupling %+v, want %.2f %%", d, want)
	}
	// Half an hour is too short for it to mean anything, and the analysis says why.
	if hr := Analyze(powered(repeat(175, 1800)), Options{}).Summary.HR; hr != nil {
		t.Fatalf("no heart rate, yet %+v", hr)
	}
	s = powered(repeat(175, 1800))
	for i := range s.HR {
		s.HR[i] = 130
	}
	d = Analyze(s, Options{}).Summary.HR.Decoupling
	if d == nil || d.Applies || !strings.Contains(d.Why, "45 minutes") {
		t.Fatalf("30 min ride: %+v", d)
	}
}

func TestHRZonesAndQuality(t *testing.T) {
	s := powered(repeat(200, 100))
	for i := range s.HR {
		s.HR[i] = []float64{100, 114, 140, 160, 180}[i/20] // 52.6, 60, 73.7, 84.2, 94.7 % of 190
	}
	for i := 40; i < 45; i++ {
		s.HR[i] = math.NaN()
	}
	a := Analyze(s, Options{})
	z := a.Zones.HR
	if len(z) != 5 || z[0].Seconds != 20 || z[1].Seconds != 20 || z[2].Seconds != 15 || z[3].Seconds != 20 || z[4].Seconds != 20 {
		t.Fatalf("HR zones %+v (114 bpm is 60 %%: zone 2)", z)
	}
	if a.Quality.HRDropoutSeconds != 5 || len(a.Quality.CleanedFrom) != 1 {
		t.Fatalf("quality %+v", a.Quality)
	}
}

// A ride is as measured as most of its power seconds: a few keyboard seconds (a sensor
// reconnecting) don't take a power meter's ride's analysis away.
func TestPowerSourceIsTheMostSecondsSource(t *testing.T) {
	ride := func(src string) Stream {
		s := Stream{Src: src, SP: make(Column, len(src)), P: make(Column, len(src))}
		for i := range src {
			s.SP[i], s.P[i] = 200, 200
			if src[i] == 'k' {
				s.P[i] = math.NaN()
			}
		}
		return s
	}
	for _, c := range []struct{ src, want string }{
		// The account's rule: measured from 90 % on a trainer or meter; under it, mixed (31 min on the
		// trainer and 29 on the keyboard isn't a measured ride).
		{strings.Repeat("t", 95) + strings.Repeat("k", 5), "measured"},
		{strings.Repeat("t", 80) + strings.Repeat("k", 20), "mixed"},
		{strings.Repeat("t", 31) + strings.Repeat("k", 29), "mixed"},
		{strings.Repeat("t", 30) + strings.Repeat("k", 70), "keyboard"},
		{strings.Repeat("e", 60) + strings.Repeat("t", 40), "estimated"},
		{strings.Repeat("k", 10), "keyboard"},
	} {
		if got := powerSource(ride(c.src)); got != c.want {
			t.Errorf("%d t, %d e, %d k: %s, want %s", strings.Count(c.src, "t"), strings.Count(c.src, "e"), strings.Count(c.src, "k"), got, c.want)
		}
	}
}

// NP runs over each stretch of power on its own: a 30-second window never spans a pause, a gap or
// keyboard seconds (20 min at 250 W, then 10 on the keyboard: NP 250, never under the average).
// The highest heart rate is the highest held 5 seconds in a row, not a spike of a few readings.
func TestNPPerStretchAndPeakHeartRate(t *testing.T) {
	n := 1800
	r := &ride{Stream: Stream{HR: make(Column, n)}, n: n, power: make([]float64, n), gap: make([]bool, n)}
	for i := range n {
		r.power[i], r.HR[i] = 250, 150
		if i >= 1200 {
			r.power[i] = math.NaN()
		}
	}
	r.HR[600] = 215 // a dry strap
	if np := r.normalizedPower(); math.Abs(np-250) > 1e-9 {
		t.Fatalf("NP %.2f, want 250", np)
	}
	if p := peakHR(r.HR); p != 150 {
		t.Fatalf("peak heart rate %.1f, want 150 (one 215 among 150s)", p)
	}
	// Held 5 s, a peak: 150s rising to 180 for 6 s reads 180; a 4 s spike reads nothing.
	for i := 900; i < 906; i++ {
		r.HR[i] = 180
	}
	for i := 1000; i < 1004; i++ {
		r.HR[i] = 230
	}
	if p := peakHR(r.HR); p != 180 {
		t.Fatalf("peak heart rate %.1f, want 180 (held 6 s; a 4 s spike to 230)", p)
	}
	// Two stretches of 10 minutes at 200 and 300 W with a pause between: NP from both, no window across.
	for i := range n {
		r.power[i] = math.NaN()
		if i < 600 {
			r.power[i] = 200
		} else if i >= 900 && i < 1500 {
			r.power[i] = 300
		}
	}
	want := math.Pow((571*math.Pow(200, 4)+571*math.Pow(300, 4))/1142, 0.25)
	if np := r.normalizedPower(); math.Abs(np-want) > 1e-6 {
		t.Fatalf("NP over two stretches %.2f, want %.2f", np, want)
	}
}

// The model's 95 % intervals use Student's t on n−2 degrees of freedom: a fit of 4 points with a
// CP standard error of 5 W is ±21.5 W, not ±9.8 (1.96) nor ±5 (one standard error).
func TestIntervalsUseStudentsT(t *testing.T) {
	if got := t95(4 - 2); math.Abs(got*5-21.515) > 1e-9 {
		t.Fatalf("t95(2)×5 = %.3f", got*5)
	}
	for df, want := range map[float64]float64{1: 12.706, 30: 2.042, 60: 2.0017, 1000: 1.9625} {
		if got := t95(df); math.Abs(got-want) > 0.002 {
			t.Errorf("t95(%v) = %.4f, want %.4f", df, got, want)
		}
	}
}

// A measured ride's power is its power meter's: wheel-speed guesses in it stay out of its curve
// (and so the model, FTP and bests) as the keyboard's do. 15 min on a smart trainer at 200 W, then
// 15 min of a basic trainer's guess at 500 W: best 5 min 200 W, not 500. An estimated ride keeps its
// guesses (its own numbers say estimated).
func TestAMeasuredRidesPowerIsItsMetersAlone(t *testing.T) {
	ride5 := func(src string, watts func(i int) float64) float64 {
		n := len(src)
		r := &ride{Stream: Stream{Src: src, P: make(Column, n), SP: make(Column, n)}, n: n, power: nulls(n), gap: make([]bool, n)}
		r.Meta.WeightKg = 75
		for i := range n {
			r.P[i], r.SP[i] = watts(i), watts(i)
		}
		r.source = powerSource(r.Stream)
		r.cleanPower()
		w, _, _ := r.meanMax().best(300)
		return w
	}
	split := func(i int) float64 { return map[bool]float64{true: 200, false: 500}[i < 900] }
	if w := ride5(strings.Repeat("t", 900)+strings.Repeat("e", 900), split); math.Abs(w-200) > 1e-9 {
		t.Fatalf("measured ride's best 5 min %.1f W, want its meter's 200", w)
	}
	if w := ride5(strings.Repeat("e", 1000)+strings.Repeat("t", 800), func(i int) float64 { return 300 }); math.Abs(w-300) > 1e-9 {
		t.Fatalf("estimated ride's best 5 min %.1f W, want its own 300", w)
	}
}

// Stopped without pausing (braked to a stop, rolling at walking pace), a ride's seconds go on: they
// are in no average and no moving time, as the ride's summary counts (the page said 170 W, the
// summary 194). Two minutes at 0.3 m/s and 0 W in a 20-minute ride: the average is the other 18's.
func TestAveragesAndMovingTimeAreTheMovingSeconds(t *testing.T) {
	s, _ := simulate(1200, false)
	var sum float64
	n := 0
	for i := range s.P {
		if i >= 600 && i < 720 {
			s.V[i], s.P[i], s.SP[i] = .3, 0, 0
			continue
		}
		if i > 0 {
			sum += s.P[i]
			n++
		}
	}
	a := Analyze(s, Options{Now: time.Now()})
	if want := sum / float64(n); math.Abs(a.Summary.Power.Avg-want) > 1 {
		t.Fatalf("average %.1f W, want the moving seconds' %.1f", a.Summary.Power.Avg, want)
	}
	if a.Summary.MovingS != 1200-120 {
		t.Fatalf("moving %v s, want %d", a.Summary.MovingS, 1200-120)
	}
}

// A stop without pausing is no riding: heart rate's average and the time in zones are the moving
// seconds' (a 10-min stop at 100 bpm made EF 1.62 for 1.53 and "How you ride" 17 % easy); a ride's
// load is over its pedalled seconds, a wheel-speed estimate's among them (a measured ride with a
// quarter estimated read TSS 75 for an hour at FTP).
func TestHeartZonesAndLoadAreTheRidingSeconds(t *testing.T) {
	s, _ := simulate(3600, false)
	s.Meta.FTP, s.Meta.HRMax = 250, 190
	for i := range s.P {
		s.P[i], s.SP[i] = 230, 230
		if s.HR != nil {
			s.HR[i] = 150
		}
		if i >= 3000 {
			s.V[i], s.P[i], s.SP[i] = 0, 0, 0
			if s.HR != nil {
				s.HR[i] = 100
			}
		}
	}
	if s.HR == nil {
		t.Skip("simulate has no heart rate")
	}
	a := Analyze(s, Options{Now: time.Now()})
	if a.Summary.HR == nil || math.Abs(a.Summary.HR.Avg-150) > .5 {
		t.Fatalf("heart rate %+v, want the riding's 150", a.Summary.HR)
	}
	stopped := 0
	for _, z := range a.Zones.Power {
		if z.Zone == 1 {
			stopped = z.Seconds
		}
	}
	if stopped > 1 {
		t.Fatalf("%v s in power zone 1: the stop counted as riding", stopped)
	}
	// An hour at FTP, the last quarter of it a basic trainer's estimate: TSS 100 (75 without it).
	e, _ := simulate(3600, false)
	e.Meta.FTP = 250
	src := []byte(e.Src)
	for i := range e.P {
		e.P[i], e.SP[i] = 250, 250
		if i >= 2700 {
			src[i] = 'e'
		}
	}
	e.Src = string(src)
	if tss := Analyze(e, Options{Now: time.Now()}).Summary.Power.TSS; math.Abs(tss-100) > 1 {
		t.Fatalf("TSS %.1f, want 100", tss)
	}
}

// A keyboard ride carries no load from its heart rate (play: no load), and a ride's fallback load
// is over its pedalled seconds.
func TestFallbackLoadIsPedalledRidingOnly(t *testing.T) {
	kb := Summary{MovingS: 3600, Power: Power{Source: "keyboard"}, HR: &HR{Avg: 171}}
	if l, _ := FallbackLoad(kb, 0, 190); l != 0 {
		t.Fatalf("keyboard ride load %.1f, want none", l)
	}
	mixed := Summary{MovingS: 3600, Power: Power{Source: "mixed", NP: 250, S: 2000}}
	if l, how := FallbackLoad(mixed, 250, 0); how != "model" || math.Abs(l-55.6) > .1 {
		t.Fatalf("mixed ride load %.1f %s, want 55.6 from its 2,000 pedalled seconds", l, how)
	}
}

// A measured ride's badges take its seconds on a trainer or power meter (MeasuredPart): all of a
// ride on the trainer, exactly; with a stretch on the keyboard (coasting in it too), the trainer's
// part and the keyboard's add up to the whole, as the summary counts it.
func TestMeasuredPartIsTheTrainersSeconds(t *testing.T) {
	s, _ := simulate(1800, false)
	if p := MeasuredPart(s); p != (Part{1, 1, 1}) {
		t.Fatalf("all on the trainer: %+v, want all of it", p)
	}
	// keys: s with seconds 600-900 (or all the others) on the keyboard.
	keys := func(others bool) Stream {
		k := s
		src := []byte(strings.Repeat("t", len(s.Src)))
		for i := range src {
			if (i >= 600 && i < 900) != others {
				src[i] = 'k'
			}
		}
		k.Src = string(src)
		return k
	}
	a, b := MeasuredPart(keys(false)), MeasuredPart(keys(true))
	sum := Analyze(keys(false), Options{}).Summary
	if !near(a.MovingS+b.MovingS, 1, 1e-9) || !near(a.DistanceM+b.DistanceM, 1, 1e-9) || !near(a.ClimbM+b.ClimbM, 1, 1e-9) || sum.ClimbM <= 0 ||
		!near(b.MovingS*sum.MovingS, 300, .5) || a.ClimbM >= 1 || b.ClimbM <= 0 {
		t.Fatalf("trainer %+v, keyboard 600-900 s %+v (summary %v s, %v m climbed)", a, b, sum.MovingS, sum.ClimbM)
	}
	// Coasting on the keyboard (no power) is the keyboard's too.
	c := keys(false)
	c.SP, c.P = slices.Clone(s.SP), slices.Clone(s.P)
	for i := 600; i < 900; i++ {
		c.SP[i], c.P[i] = 0, math.NaN()
	}
	if p := MeasuredPart(c); !near(p.MovingS, a.MovingS, 1e-12) || !near(p.DistanceM, a.DistanceM, 1e-12) {
		t.Fatalf("coasting on the keyboard: %+v, want %+v", p, a)
	}
}
