package analysis

import (
	"math"
	"math/rand/v2"
	"testing"
)

// naiveNP is Coggan's definition read literally: average each full 30-second window, raise to the
// fourth power, average those, take the fourth root.
func naiveNP(p []float64) float64 {
	var acc float64
	var n int
	for i := 29; i < len(p); i++ {
		var sum float64
		for k := i - 29; k <= i; k++ {
			sum += p[k]
		}
		acc += math.Pow(sum/30, 4)
		n++
	}
	return math.Pow(acc/float64(n), 0.25)
}

func TestNormalizedPower(t *testing.T) {
	onOff := make([]float64, 3600)
	for i := range onOff {
		if (i/30)%2 == 0 {
			onOff[i] = 400
		}
	}
	cases := []struct {
		name   string
		p      []float64
		lo, hi float64 // a hand calculation's range
	}{
		{"constant 250 W", repeat(250, 3600), 250, 250},
		// The 30 s average of 30 s on / 30 s off rises and falls in a triangle between 0 and 400 W;
		// the mean fourth power of a triangle is 400⁴/5, so NP ≈ 400 / 5^¼ ≈ 267.5 W.
		{"30 s on, 30 s off at 400/0 W", onOff, 265, 270},
	}
	for _, c := range cases {
		got := normalizedPower(c.p)
		if want := naiveNP(c.p); !near(got, want, 1e-9) {
			t.Errorf("%s: NP %.6f, the definition gives %.6f", c.name, got, want)
		}
		if got < c.lo-1e-9 || got > c.hi+1e-9 {
			t.Errorf("%s: NP %.2f outside %.1f–%.1f", c.name, got, c.lo, c.hi)
		}
		a := Analyze(powered(c.p), Options{})
		if !near(a.Summary.Power.NP, got, 0.05) || a.Summary.Power.Source != "measured" {
			t.Errorf("%s: Analyze NP %v (%s), want %.1f", c.name, a.Summary.Power.NP, a.Summary.Power.Source, got)
		}
	}
}

func TestHourAtFTPIsHundredTSS(t *testing.T) {
	a := Analyze(powered(repeat(250, 3600)), Options{})
	p := a.Summary.Power
	if p.FTP != 250 || p.FTPSource != "set" || p.IF != 1 || p.TSS != 100 || p.VI != 1 || p.Avg != 250 || p.KJ != 900 {
		t.Fatalf("1 h at FTP: %+v", p)
	}
	// Options.FTP overrides the stream's: the same hour at FTP 300 is IF 0.833, TSS 69.4.
	p = Analyze(powered(repeat(250, 3600)), Options{FTP: 300}).Summary.Power
	if p.FTP != 300 || p.IF != 0.833 || p.TSS != 69.4 {
		t.Fatalf("FTP 300: %+v", p)
	}
	// Power zones: all of it in Z4 (91–105 % of FTP), 1 h of it.
	z := Analyze(powered(repeat(250, 3600)), Options{}).Zones.Power
	if len(z) != 7 || z[3].Seconds != 3600 || z[3].Low != 225 || z[3].High != 262.5 || z[6].High != 0 {
		t.Fatalf("zones %+v", z)
	}
}

// randomRide is power with pauses (t jumps) and dropouts of 1 to 6 s.
func randomRide(rng *rand.Rand, n int) Stream {
	p := make([]float64, n)
	for i := range p {
		p[i] = math.Round(rng.Float64() * 700)
	}
	for k := 0; k < n/60; k++ {
		start, length := rng.IntN(n), 1+rng.IntN(6)
		for i := start; i < min(n, start+length); i++ {
			p[i] = math.NaN()
		}
	}
	s := powered(p)
	shift := 0.0
	for i := range n {
		if i > 0 && rng.IntN(150) == 0 {
			shift += 3000 + float64(rng.IntN(60000)) // a pause of 3 to 63 s
		}
		s.T[i] += shift
	}
	return s
}

// bruteCurve is the best mean power for every duration, from every window that has no pause
// (a step over 2.5 s) and no unfilled dropout inside, after filling dropouts of up to 3 s between
// readings in a straight line.
func bruteCurve(s Stream) map[int]float64 {
	n := len(s.T)
	pause := func(i int) bool { return i > 0 && s.T[i]-s.T[i-1] > 2500 }
	p := append([]float64(nil), s.P...)
	for i := 0; i < n; i++ {
		if !math.IsNaN(p[i]) {
			continue
		}
		j := i
		for j < n && math.IsNaN(s.P[j]) {
			j++
		}
		bridged := false
		for k := i; k <= j && k < n; k++ {
			bridged = bridged || pause(k)
		}
		if i > 0 && j < n && j-i <= 3 && !bridged {
			for k := i; k < j; k++ {
				p[k] = s.P[i-1] + (s.P[j]-s.P[i-1])*float64(k-i+1)/float64(j-i+1)
			}
		}
		i = j
	}
	best := map[int]float64{}
	for start := range n {
		sum := 0.0
		for end := start; end < n; end++ {
			if math.IsNaN(p[end]) || (end > start && pause(end)) {
				break
			}
			sum += p[end]
			d := end - start + 1
			if w, seen := best[d]; !seen || sum/float64(d) > w {
				best[d] = sum / float64(d)
			}
		}
	}
	return best
}

func TestMeanMaxMatchesBruteForce(t *testing.T) {
	rng := rand.New(rand.NewPCG(1, 2))
	for trial := range 4 {
		s := randomRide(rng, 2000)
		want := bruteCurve(s)
		a := Analyze(s, Options{})
		if len(a.Curve) == 0 {
			t.Fatal("no curve")
		}
		longest := 0
		for d := range want {
			longest = max(longest, d)
		}
		ds := curveDurations(longest)
		if len(a.Curve) != len(ds) {
			t.Fatalf("trial %d: %d curve points, want %d (to %d s)", trial, len(a.Curve), len(ds), ds[len(ds)-1])
		}
		r := prepare(s, Options{})
		for i, pt := range a.Curve {
			if pt.S != ds[i] || !near(pt.W, want[pt.S], 0.05+1e-9) {
				t.Fatalf("trial %d: %d s = %v W, brute force %v W", trial, pt.S, pt.W, want[pt.S])
			}
			// The window it points at is that power and has no pause inside.
			var sum float64
			for k := pt.At; k < pt.At+pt.S; k++ {
				sum += r.power[k]
				if k > pt.At && r.gap[k] {
					t.Fatalf("trial %d: the %d s window at %d spans a pause", trial, pt.S, pt.At)
				}
			}
			if !near(sum/float64(pt.S), pt.W, 0.05+1e-9) {
				t.Fatalf("trial %d: window at %d averages %v, curve says %v", trial, pt.At, sum/float64(pt.S), pt.W)
			}
		}
	}
}

func TestPausesAreNotBridged(t *testing.T) {
	// 300 s at 300 W, a 60 s pause, 300 s at 300 W: no 301 s effort exists.
	s := powered(repeat(300, 600))
	for i := 300; i < 600; i++ {
		s.T[i] += 60000
	}
	a := Analyze(s, Options{})
	last := a.Curve[len(a.Curve)-1]
	if last.S != 300 || last.W != 300 {
		t.Fatalf("curve ends at %d s %v W, want 300 s", last.S, last.W)
	}
	if a.Quality.GapSeconds != 60 || a.Summary.ElapsedS != 659 {
		t.Fatalf("gap %v s, elapsed %v s", a.Quality.GapSeconds, a.Summary.ElapsedS)
	}
	// A 3 s dropout is filled and the stretch goes on; a 4 s one ends it.
	p := repeat(200, 100)
	for i := 40; i < 43; i++ {
		p[i] = math.NaN()
	}
	if c := Analyze(powered(p), Options{}).Curve; c[len(c)-1].S != 100 {
		t.Fatalf("3 s dropout: curve ends at %d s", c[len(c)-1].S)
	}
	p[43] = math.NaN()
	if c := Analyze(powered(p), Options{}).Curve; c[len(c)-1].S != 56 {
		t.Fatalf("4 s dropout: curve ends at %d s, want 56", c[len(c)-1].S)
	}
}

func TestSpikesAreFixed(t *testing.T) {
	p := repeat(200, 120)
	p[30] = 3000              // a 1 s spike
	p[60], p[61] = 2600, 2800 // a 2 s one
	p[90], p[91], p[92] = 2500, 2500, 2500
	a := Analyze(powered(p), Options{})
	if a.Quality.SpikesFixed != 2 || a.Summary.Power.Max != 2500 {
		t.Fatalf("spikes fixed %d, max %v (a 3 s surge is left alone)", a.Quality.SpikesFixed, a.Summary.Power.Max)
	}
	if a.Efforts[0].Label != "5s" || a.Efforts[0].W != 1580 {
		t.Fatalf("best 5 s %+v, want the 3 s surge: (200 + 3·2500 + 200) / 5 = 1580 W", a.Efforts[0])
	}
}

func TestWBalSkiba(t *testing.T) {
	// 100 s at CP + 100 W from full W′ (20 kJ), then 300 s at CP − 100 W.
	p := append(repeat(350, 100), repeat(150, 300)...)
	opt := Options{CP: 250, WPrime: 20000}
	r := prepare(powered(p), opt)
	w, bal := r.wbal(opt)
	if bal[99] != 10000 {
		t.Fatalf("after 100 s at CP+100 W: %v J, want exactly 10000", bal[99])
	}
	for k := 1; k <= 300; k++ {
		want := 20000 - 10000*math.Exp(-100*float64(k)/20000)
		if !near(bal[99+k], want, 1e-6) || bal[99+k] > 20000 {
			t.Fatalf("%d s into recovery: %v J, want %v", k, bal[99+k], want)
		}
	}
	if w.Source != "model" || w.Min != 10000 || w.MinAt != 99 || w.Breach || len(w.Series) != 400 {
		t.Fatalf("summary %+v", *w)
	}
	// Recovery never overfills: a long easy ride stays at W′.
	_, bal = prepare(powered(repeat(100, 600)), opt).wbal(opt)
	for i, x := range bal {
		if x > 20000 {
			t.Fatalf("W′bal %v above W′ at %d", x, i)
		}
	}
	// 300 s at CP + 100 W asks for 30 kJ: the model is breached.
	a := Analyze(powered(repeat(350, 300)), opt)
	if !a.WBal.Breach || a.WBal.Min != -10000 {
		t.Fatalf("breach: %+v", a.WBal)
	}
	// Without a model, CP is FTP and W′ 20 kJ, and the analysis says so.
	if a := Analyze(powered(repeat(350, 100)), Options{}); a.WBal.Source != "ftp" || a.WBal.CP != 250 || a.WBal.End != 10000 {
		t.Fatalf("ftp fallback: %+v", a.WBal)
	}
	// A 61 s pause recovers 60 s at 0 W before the next second's power counts.
	s := powered(append(repeat(350, 100), repeat(250, 1)...))
	s.T[100] += 60000
	r = prepare(s, opt)
	_, bal = r.wbal(opt)
	if want := 20000 - 10000*math.Exp(-250*60.0/20000); !near(bal[100], want, 1e-6) {
		t.Fatalf("after a pause: %v J, want %v", bal[100], want)
	}
}
