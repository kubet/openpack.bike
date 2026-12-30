package analysis

import "math"

// MaxPoint is the best mean power for a duration: S seconds from sample At.
type MaxPoint struct {
	S  int     `json:"s"`
	W  float64 `json:"w"`
	At int     `json:"at"` // index of the window's first sample
}

// Effort is a best effort over a standard duration.
type Effort struct {
	Label  string  `json:"label"` // 5s, 1min, 5min, 20min, 60min
	S      int     `json:"s"`
	W      float64 `json:"w"`
	WKg    float64 `json:"wkg"`
	StartS float64 `json:"startS"` // seconds from the first sample
	StartD float64 `json:"startD"` // ride distance (m)
}

// meanMax finds best mean powers with prefix sums. Windows stay inside runs: stretches of power
// readings with no pause and no unfilled dropout, so a best effort never spans a stop.
type meanMax struct {
	pre     []float64 // pre[i] is the sum of power before sample i
	runs    [][2]int  // [first, end) sample indexes
	longest int
}

func (r *ride) meanMax() meanMax {
	m := meanMax{pre: make([]float64, r.n+1)}
	start := -1
	for i := 0; i <= r.n; i++ {
		ok := i < r.n && !math.IsNaN(r.power[i])
		if start >= 0 && (!ok || r.gap[i]) {
			m.runs = append(m.runs, [2]int{start, i})
			m.longest = max(m.longest, i-start)
			start = -1
		}
		if ok && start < 0 {
			start = i
		}
		if i < r.n {
			m.pre[i+1] = m.pre[i]
			if ok {
				m.pre[i+1] += r.power[i]
			}
		}
	}
	return m
}

// best is the highest mean power over dur seconds, and where its window starts.
func (m meanMax) best(dur int) (watts float64, at int, ok bool) { return m.bestFrom(dur, 0) }

// bestFrom is best over the windows that start at sample `from` or later.
func (m meanMax) bestFrom(dur, from int) (watts float64, at int, ok bool) {
	top := math.Inf(-1)
	for _, run := range m.runs {
		for j := max(run[0], from); j+dur <= run[1]; j++ {
			if s := m.pre[j+dur] - m.pre[j]; s > top {
				top, at = s, j
			}
		}
	}
	if math.IsInf(top, -1) {
		return 0, 0, false
	}
	return top / float64(dur), at, true
}

// curveDurations are every second to 10 minutes, then steps of about 2 % up to longest, and every
// whole 5 minutes among them (20 minutes, an hour: the durations people ask for). The steps are
// the same for every ride, so curves line up across rides.
func curveDurations(longest int) []int {
	var ds []int
	for d := 1; d <= min(600, longest); d++ {
		ds = append(ds, d)
	}
	for x := 600.0; ; {
		x *= 1.02
		d := int(math.Round(x))
		// The whole 5 minutes this step passes, then the step itself.
		for m := (ds[len(ds)-1]/300 + 1) * 300; m < d && m <= longest; m += 300 {
			ds = append(ds, m)
		}
		if d > longest {
			return ds
		}
		if d > ds[len(ds)-1] {
			ds = append(ds, d)
		}
	}
}

// curve is the ride's mean-maximal power at curveDurations. It is not forced to fall with duration:
// a longer window that ends in a sprint can beat a shorter one only if the data says so.
func (m meanMax) curve() []MaxPoint {
	if m.longest == 0 {
		return nil
	}
	ds := curveDurations(m.longest)
	out := make([]MaxPoint, 0, len(ds))
	for _, d := range ds {
		if w, at, ok := m.best(d); ok {
			out = append(out, MaxPoint{S: d, W: round(w, 1), At: at})
		}
	}
	return out
}

var effortDurations = []struct {
	label string
	s     int
}{{"5s", 5}, {"1min", 60}, {"5min", 300}, {"20min", 1200}, {"60min", 3600}}

func (r *ride) efforts(m meanMax) []Effort {
	var out []Effort
	for _, e := range effortDurations {
		w, at, ok := m.best(e.s)
		if !ok {
			continue
		}
		out = append(out, Effort{Label: e.label, S: e.s, W: round(w, 1), WKg: round(w/r.Meta.WeightKg, 2),
			StartS: round(r.tS[at], 1), StartD: round(r.D[at]-r.D[0], 1)})
	}
	return out
}

// WBal is the rider's W′ balance through the ride: the work above critical power they have left.
type WBal struct {
	CP     float64 `json:"cp"`
	WPrime float64 `json:"wPrime"`
	// The rider's recovery rate against Skiba's (recovery.go): 1 unless their rides show faster.
	Recovery float64 `json:"recovery"`
	// MinSkiba is the lowest at Skiba\'s own rate (Min when Recovery is 1): what picks the rides
	// that bound the rate, whatever rate the ride was kept at (J).
	MinSkiba float64      `json:"minSkiba"`
	Source   string       `json:"source"` // model, or ftp (CP taken as FTP, W′ as 20 kJ)
	Min      float64      `json:"min"`    // J
	MinAt    float64      `json:"minAt"`  // s
	End      float64      `json:"end"`
	Breach   bool         `json:"breach"` // went below 0: the model underestimates the rider
	Series   [][2]float64 `json:"series"` // [s, J], each the lowest of its stretch of the ride
}

const maxSeriesPoints = 600

// wbal runs Skiba's differential W′ balance model: above CP, W′ drains by the work above CP; below
// it, W′ recovers exponentially toward full with time constant W′/(R·(CP − P)), R the rider's
// recovery rate (recovery.go; 1 when unknown). Pauses recover at 0 W; seconds with no power reading
// leave the balance as it was. It returns the balance at every sample as well.
func (r *ride) wbal(opt Options) (*WBal, []float64) {
	cp, wp, source := opt.CP, opt.WPrime, "model"
	if cp <= 0 || wp <= 0 {
		cp, wp, source = r.ftp, defaultWPrime, "ftp"
	}
	if cp <= 0 {
		return nil, nil
	}
	rate := 1.0
	if source == "model" && opt.Recovery > 0 {
		rate = opt.Recovery
	}
	bal := make([]float64, r.n)
	r.balance(cp, wp, rate, bal)
	minI := 0
	for i, w := range bal {
		if w < bal[minI] {
			minI = i
		}
	}
	w, minSkiba := bal[r.n-1], bal[minI]
	if rate != 1 {
		minSkiba = r.balance(cp, wp, 1, nil)
	}
	out := &WBal{CP: round(cp, 1), WPrime: round(wp, 0), Recovery: rate, MinSkiba: round(minSkiba, 0), Source: source, Min: round(bal[minI], 0),
		MinAt: round(r.ridingTime()[minI], 1), End: round(w, 0), Breach: bal[minI] < 0}
	buckets := min(maxSeriesPoints, r.n)
	out.Series = make([][2]float64, 0, buckets)
	for b := range buckets {
		lo, hi := b*r.n/buckets, (b+1)*r.n/buckets
		k := lo
		for i := lo; i < hi; i++ {
			if bal[i] < bal[k] {
				k = i
			}
		}
		out.Series = append(out.Series, [2]float64{round(r.tS[k], 1), round(bal[k], 0)})
	}
	return out, bal
}
