package analysis

import (
	"cmp"
	"math"
	"slices"
	"sort"
	"time"
)

// CurvePoint is the best power for one duration across rides, and which ride set it.
type CurvePoint struct {
	S     int       `json:"s"`
	W     float64   `json:"w"`
	Ride  string    `json:"ride"`
	At    time.Time `json:"at"`    // when that ride started
	Start int       `json:"start"` // the window's first sample in that ride
	// mixed: FitCurve found a stretch of it under evenRatio of its best part (efforts and riding
	// between): fitted, but no FTP from it.
	mixed bool
}

// RideCurve is one ride's mean-maximal power (its Analysis.Curve) and when the ride started.
type RideCurve struct {
	At    time.Time
	Curve []MaxPoint
}

// BestCurve is the highest power at each duration across rides (keyed by ride ID), in order of
// duration. On a tie the earlier ride keeps the mark.
func BestCurve(curves map[string]RideCurve) []CurvePoint {
	best := map[int]CurvePoint{}
	for id, rc := range curves {
		for _, p := range rc.Curve {
			c := CurvePoint{S: p.S, W: p.W, Ride: id, At: rc.At, Start: p.At}
			if b, ok := best[p.S]; !ok || beats(c, b) {
				best[p.S] = c
			}
		}
	}
	out := make([]CurvePoint, 0, len(best))
	for _, c := range best {
		out = append(out, c)
	}
	slices.SortFunc(out, func(a, b CurvePoint) int { return cmp.Compare(a.S, b.S) })
	return out
}

// FitCurve is the best curve the model is fitted to: BestCurve with no ride's tail windows. Where a
// best is one, the next best at its length that isn't is taken (only those are checked).
func FitCurve(curves map[string]RideCurve) []CurvePoint {
	sorted := map[string][]MaxPoint{}
	byS := func(id string) []MaxPoint {
		c, ok := sorted[id]
		if !ok {
			c = curves[id].Curve
			if !slices.IsSortedFunc(c, func(a, b MaxPoint) int { return cmp.Compare(a.S, b.S) }) {
				c = slices.SortedFunc(slices.Values(c), func(a, b MaxPoint) int { return cmp.Compare(a.S, b.S) })
			}
			sorted[id] = c
		}
		return c
	}
	// Marks a best mixed or not, and says whether it is a tail.
	isTail := func(c *CurvePoint) bool {
		e := evenness(MaxPoint{S: c.S, W: c.W, At: c.Start}, byS(c.Ride))
		c.mixed = e < evenRatio
		return e < tailRatio
	}
	best := BestCurve(curves)
	out := make([]CurvePoint, 0, len(best))
	for _, b := range best {
		if b.S < fitMinS || b.S > fitMaxS || !isTail(&b) {
			out = append(out, b)
			continue
		}
		var others []CurvePoint
		for id, rc := range curves {
			c := byS(id)
			if i, ok := slices.BinarySearchFunc(c, b.S, func(q MaxPoint, s int) int { return cmp.Compare(q.S, s) }); ok && id != b.Ride {
				others = append(others, CurvePoint{S: b.S, W: c[i].W, Ride: id, At: rc.At, Start: c[i].At})
			}
		}
		slices.SortFunc(others, func(x, y CurvePoint) int {
			if beats(x, y) {
				return -1
			}
			if beats(y, x) {
				return 1
			}
			return 0
		})
		for i := range others {
			if !isTail(&others[i]) {
				out = append(out, others[i])
				break
			}
		}
	}
	return out
}

// A window of the fitted lengths is a tail when a window of the same ride inside it, a third to two
// thirds as long, averages more than its other seconds (a third of it at least: a real stretch, not
// a short dip) by over a third (they are under tailRatio of it): a hard effort and easy riding after
// or before it. Its power is real but not the rider's limit at its length, so the fit leaves it out
// (an 8-minute effort and 12 easy minutes is no 20-minute effort: as one, it pulled CP and the FTP
// down). An even effort, or one paced a little fast or slow, keeps its other seconds near its best.
const tailRatio = 0.75

// evenRatio: a long best whose other seconds keep this share of its best part is one effort, an FTP
// can come from it (a window of two efforts and tempo between ran 0.79-0.82, and read 3 % low).
const evenRatio = 0.85

// evenness is p's other seconds against its best part: the least, over the windows of its ride
// (byS, in order of length) a third to two thirds as long inside it, about 2 % apart in length (as
// the curve is past 10 minutes), of what the rest of p averages as a share of that window; 1 with none.
func evenness(p MaxPoint, byS []MaxPoint) float64 {
	least, next := 1.0, 0
	from, _ := slices.BinarySearchFunc(byS, (p.S+2)/3, func(q MaxPoint, s int) int { return cmp.Compare(q.S, s) })
	for _, q := range byS[from:] {
		if 3*q.S > 2*p.S {
			break
		}
		if q.S < next || q.At < p.At || q.At+q.S > p.At+p.S {
			continue
		}
		next = q.S + max(1, q.S/50)
		least = min(least, (p.W*float64(p.S)-q.W*float64(q.S))/float64(p.S-q.S)/q.W)
	}
	return least
}

func beats(c, b CurvePoint) bool {
	if c.W != b.W {
		return c.W > b.W
	}
	if !c.At.Equal(b.At) {
		return c.At.Before(b.At)
	}
	return c.Ride < b.Ride
}

// Model is a rider's power–duration model: Morton's three-parameter critical power model,
// P(t) = CP + W′ / (t + W′/(Pmax − CP)). CP is the power that can be held for a long time without
// running down W′, the work that can be done above it. CP is not FTP: EFTP is the model's estimate
// of it (ftpShare of its 20-minute power), with its 95 % interval's half-width.
type Model struct {
	CP        float64 `json:"cp"`
	WPrime    float64 `json:"wPrime"` // J
	Pmax      float64 `json:"pmax"`
	EFTP      float64 `json:"eftp"`      // W; 0 until the fit holds an all-out effort of ftpLongS
	EFTPHalf  float64 `json:"eftpHalf"`  // W
	CPSEE     float64 `json:"cpSee"`     // standard error of CP (W)
	WPrimeSEE float64 `json:"wPrimeSee"` // standard error of W′ (J)
	// The 95 % intervals' half-widths of CP (W) and W′ (J), as EFTPHalf is: Student's t on the fit's
	// n−2 degrees of freedom times the standard error (three efforts make a wide interval).
	CPHalf       float64      `json:"cpHalf"`
	WPrimeHalf   float64      `json:"wPrimeHalf"`
	CPSEEPct     float64      `json:"cpSeePct"`
	WPrimeSEEPct float64      `json:"wPrimeSeePct"`
	OK           bool         `json:"ok"`         // enough independent efforts, CP within 5 % and W′ within 10 %
	PmaxFitted   bool         `json:"pmaxFitted"` // a sprint (1–10 s) fitted: else Pmax follows τ's prior
	Points       []CurvePoint `json:"points"`
	Efforts      int          `json:"efforts"`        // independent efforts among Points (a ride's windows that don't overlap)
	Need         string       `json:"need,omitempty"` // what to ride to get a model, when not OK
	fit          morton
	LongEfforts  int `json:"-"` // independent 2–20 min efforts the fit stands on
}

// DayCV is how much an all-out effort varies from one day to the next (as a share): about 2-3 % for
// cycling performance tests (Hopkins, Schabort & Hawley 2001). The fit is to a rider's best days, so
// without it the interval held only the fit's error: a backtest found real all-out rides inside a
// ±0.3 % interval 0-14 % of the time (internal/analysis/backtest.go).
const DayCV = .025

// DaySpread is how far CP and W′ could move with the days alone (one standard deviation): DayCV of
// each, averaged down over the independent 2–20 min efforts the fit stands on.
func (m Model) DaySpread() (cp, wPrime float64) {
	k := math.Sqrt(float64(max(1, m.LongEfforts)))
	return DayCV * m.CP / k, DayCV * m.WPrime / k
}

// Predict is the model's best for `s` seconds and the half-width of its 95 % prediction interval:
// the fit's own error at that duration (CP and W′ with their covariance, τ held), the scatter of
// the efforts about it, and a day's spread (DayCV). ok false without a fitted model.
func (m Model) Predict(s int) (w, half float64, ok bool) {
	f := m.fit
	if !m.OK || !f.ok || f.n < 3 {
		return 0, 0, false
	}
	x, w := 1/(float64(s)+f.tau), f.at(float64(s))
	v := f.s2/f.det*(f.sxx-2*x*f.sx+f.n*x*x) + f.s2 + (DayCV*w)*(DayCV*w)
	return w, t95(f.n-2) * math.Sqrt(math.Max(0, v)), true
}

// t95 is Student's t for a two-sided 95 % interval on `df` degrees of freedom (a fit of n points to
// two parameters has n−2): 1.96 is only right for many; 3 points give 12.7.
func t95(df float64) float64 {
	table := [...]float64{12.706, 4.303, 3.182, 2.776, 2.571, 2.447, 2.365, 2.306, 2.262, 2.228, 2.201, 2.179, 2.160, 2.145, 2.131,
		2.120, 2.110, 2.101, 2.093, 2.086, 2.080, 2.074, 2.069, 2.064, 2.060, 2.056, 2.052, 2.048, 2.045, 2.042}
	switch d := int(df); {
	case d < 1:
		return table[0]
	case d <= len(table):
		return table[d-1]
	default:
		return 1.96 + 2.5/df // within 0.002 of the table past 30
	}
}

// The fit uses best efforts of 2 to 20 minutes; 1–10 s efforts only pin down Pmax. Points more than
// 5 % below the fit weren't all-out and are dropped. Fitted points are kept about 5 % apart in
// duration so every part of the range counts alike.
const (
	fitMinS     = 120
	fitMaxS     = 1200
	anchorMaxS  = 10
	fitBelow    = 0.95
	fitSpacing  = 1.05
	maxFitIters = 20
)

// FTP from the model: 95 % of its 20-minute power, the usual rule for a 20-minute effort, inside the
// durations the fit and its backtest cover. Not CP: it is held for only about 23 minutes and sits
// about 3 % above that FTP (Karsten et al. 2021: CP 256 W, FTP 249 W), and the model's hour runs
// above CP, being Morton's curve with no fall past it. Only once a best of about 12 minutes or more
// (the curve's 703 s and up) sits on the fit, within ftpNear of it: a 20-minute power from shorter
// efforts is a guess, and one from a long window of mixed efforts reads low.
const (
	ftpShare = 0.95
	ftpFromS = 1200
	ftpLongS = 700
	ftpNear  = 0.97
)

// tauPrior is τ when no sprint is fitted: a usual rider's (W′ 20 kJ, a 1000 W sprint, CP 250 W: 27 s).
const tauPrior = 25.0

// FTPNeed is what to ride for the model's FTP, when it has none yet.
const FTPNeed = "Ride all-out for 12–20 minutes and the model gives your FTP too."

// FitModel fits Morton's model to a best curve by least squares in watts. For a fixed
// τ = W′/(Pmax − CP) the model is linear in CP and W′, so τ is searched (a log grid, then golden
// section) and CP and W′ solved exactly on the 2–20 minute points at each τ; the 1–10 s points
// count in the error τ is chosen by, so they set Pmax without pulling CP or W′. Standard errors
// are those of that linear fit.
func FitModel(best []CurvePoint) Model {
	var long, short []CurvePoint
	for _, p := range maximal(best) {
		switch {
		case p.S >= fitMinS && p.S <= fitMaxS:
			long = append(long, p)
		case p.S >= 1 && p.S <= anchorMaxS:
			short = append(short, p)
		}
	}
	slices.SortFunc(long, func(a, b CurvePoint) int { return cmp.Compare(a.S, b.S) })
	unspaced := long
	long = spaced(long)
	var f morton
	for iter := 0; ; iter++ {
		f = fitMorton(long, short)
		if !f.ok || iter == maxFitIters {
			break
		}
		kl, ks := allOut(long, f), allOut(short, f)
		if len(kl) == len(long) && len(ks) == len(short) {
			break
		}
		long, short = kl, ks
	}
	m := Model{Points: append(slices.Clone(short), long...), fit: f, PmaxFitted: len(short) > 0}
	m.Efforts = efforts(m.Points)
	if f.ok {
		m.CP, m.WPrime, m.Pmax = round(f.cp, 1), round(f.wp, 0), round(f.cp+f.wp/f.tau, 0)
		m.CPSEE, m.WPrimeSEE = round(f.cpSE, 1), round(f.wpSE, 0)
		// The 95 % range holds the fit's error and the days' spread (DaySpread), as Predict's does:
		// from the fit alone, efforts a few per cent off on their days gave "CP 220 ± 13" at 250.
		m.LongEfforts = efforts(long)
		t, dayCP, dayWP := t95(f.n-2), DayCV*f.cp/math.Sqrt(float64(max(1, m.LongEfforts))), DayCV*f.wp/math.Sqrt(float64(max(1, m.LongEfforts)))
		m.CPHalf = round(math.Hypot(t*f.cpSE, 1.96*dayCP), 1)
		m.WPrimeHalf = round(math.Hypot(t*f.wpSE, 1.96*dayWP), 0)
		m.CPSEEPct, m.WPrimeSEEPct = round(f.cpSE/f.cp*100, 1), round(f.wpSE/f.wp*100, 1)
	}
	switch {
	case !f.ok || efforts(long) < 2:
		m.Need = need(long)
	case f.cpSE > 0.05*f.cp || f.wpSE > 0.1*f.wp:
		m.Need = "Your best efforts don't agree on one model yet: ride all-out for 3–5 minutes and for 12–20 minutes on fresh legs."
	default:
		m.OK = true
		if slices.ContainsFunc(unspaced, func(p CurvePoint) bool { return p.S >= ftpLongS && !p.mixed && p.W >= ftpNear*f.at(float64(p.S)) }) {
			w, half, _ := m.Predict(ftpFromS)
			m.EFTP, m.EFTPHalf = round(ftpShare*w, 1), round(ftpShare*half, 1)
		}
	}
	return m
}

// maximal keeps the best curve's maximal efforts: the points on the upper hull of work against
// time (or within 0.5 % of it). A rider's real limit is concave in that plane (Morton's model is),
// so a point under the hull is a hard effort diluted by easier seconds (a 3-minute effort and
// twenty seconds of riding along, at 200 s): a point the rider could have beaten, not a limit.
func maximal(best []CurvePoint) []CurvePoint {
	ps := slices.Clone(best)
	slices.SortFunc(ps, func(a, b CurvePoint) int { return cmp.Compare(a.S, b.S) })
	work := func(p CurvePoint) float64 { return p.W * float64(p.S) }
	var hull []CurvePoint
	for _, p := range ps {
		for len(hull) >= 2 {
			o, a := hull[len(hull)-2], hull[len(hull)-1]
			// Drop a while o→a→p doesn't turn clockwise (a is on or under the chord o→p).
			if float64(a.S-o.S)*(work(p)-work(o))-(work(a)-work(o))*float64(p.S-o.S) < 0 {
				break
			}
			hull = hull[:len(hull)-1]
		}
		hull = append(hull, p)
	}
	var out []CurvePoint
	for _, p := range ps {
		k := sort.Search(len(hull), func(i int) bool { return hull[i].S >= p.S })
		if k == len(hull) {
			continue
		}
		top := work(hull[k])
		if hull[k].S != p.S && k > 0 {
			a, b := hull[k-1], hull[k]
			top = work(a) + (work(b)-work(a))*float64(p.S-a.S)/float64(b.S-a.S)
		}
		if work(p) >= 0.995*top {
			out = append(out, p)
		}
	}
	return out
}

// spaced keeps points (in order of duration) at least fitSpacing apart.
func spaced(ps []CurvePoint) []CurvePoint {
	var out []CurvePoint
	for _, p := range ps {
		if len(out) == 0 || float64(p.S) >= float64(out[len(out)-1].S)*fitSpacing {
			out = append(out, p)
		}
	}
	return out
}

func allOut(ps []CurvePoint, f morton) []CurvePoint {
	var out []CurvePoint
	for _, p := range ps {
		if p.W >= fitBelow*f.at(float64(p.S)) {
			out = append(out, p)
		}
	}
	return out
}

// efforts counts independent efforts among the points: windows from different rides, or windows
// of one ride that don't overlap (the most that can be picked).
func efforts(ps []CurvePoint) int {
	byRide := map[string][][2]int{}
	for _, p := range ps {
		byRide[p.Ride] = append(byRide[p.Ride], [2]int{p.Start, p.Start + p.S})
	}
	n := 0
	for _, ws := range byRide {
		slices.SortFunc(ws, func(a, b [2]int) int { return cmp.Compare(a[1], b[1]) })
		end := math.MinInt
		for _, w := range ws {
			if w[0] >= end {
				n++
				end = w[1]
			}
		}
	}
	return n
}

func need(long []CurvePoint) string {
	var short, sustained bool
	for _, p := range long {
		short = short || p.S <= 360
		sustained = sustained || p.S >= 600
	}
	switch {
	case short && !sustained:
		return "Ride all-out for 12–20 minutes to fit your model."
	case sustained && !short:
		return "Ride all-out for 3–5 minutes to fit your model."
	}
	return "Ride all-out for 3–5 minutes and for 12–20 minutes to fit your model."
}

// morton is a fit of Morton's model with τ = W′/(Pmax − CP).
type morton struct {
	cp, wp, tau float64
	cpSE, wpSE  float64
	// The linear fit's sums, for prediction intervals: residual variance, points, Σx, Σx², det.
	s2, n, sx, sxx, det float64
	ok                  bool
}

func (f morton) at(s float64) float64 { return f.cp + f.wp/(s+f.tau) }

func fitMorton(long, short []CurvePoint) morton {
	if len(long) < 3 {
		return morton{}
	}
	// No sprint to find τ by (ERG intervals alone): a rider's usual τ, not the 2–20 minute points'
	// pick, which noise drove to the bound (W′ 60 % high, so a W′ never seen running low).
	if len(short) == 0 {
		return linearFit(long, tauPrior)
	}
	cost := func(tau float64) float64 {
		f := linearFit(long, tau)
		if !f.ok {
			return math.Inf(1)
		}
		var sse float64
		for _, p := range short {
			r := p.W - f.at(float64(p.S))
			sse += r * r
		}
		return sse + f.sse(long)
	}
	// τ (seconds) on a log grid, then golden section around the best. τ = W′/(Pmax − CP) is about
	// 3-80 s for a rider (W′ 5-35 kJ, a sprint 2-6 × CP); searched past that, a rider who never
	// sprinted (ERG intervals alone: their best 5 s is an interval's power) bent the fit to τ near
	// 1000 s to meet it (CP 140 W, W′ 263 kJ for a rider of 250 W, 20 kJ). Held to 2-150 s, those
	// seconds fall under the fit and out of it (and then τ is tauPrior).
	const lo, hi, ratio = 2.0, 150.0, 1.05
	bestTau, bestCost := 0.0, math.Inf(1)
	for tau := lo; tau <= hi; tau *= ratio {
		if c := cost(tau); c < bestCost {
			bestTau, bestCost = tau, c
		}
	}
	if math.IsInf(bestCost, 1) {
		return morton{}
	}
	a, b := bestTau/ratio, bestTau*ratio
	g := (math.Sqrt(5) - 1) / 2
	x1, x2 := b-g*(b-a), a+g*(b-a)
	c1, c2 := cost(x1), cost(x2)
	for range 60 {
		if c1 < c2 {
			b, x2, c2 = x2, x1, c1
			x1 = b - g*(b-a)
			c1 = cost(x1)
		} else {
			a, x1, c1 = x1, x2, c2
			x2 = a + g*(b-a)
			c2 = cost(x2)
		}
	}
	tau := (a + b) / 2
	if cost(tau) > bestCost {
		tau = bestTau
	}
	return linearFit(long, tau)
}

// linearFit solves CP and W′ by least squares for a fixed τ: P = CP + W′·x with x = 1/(t + τ).
func linearFit(ps []CurvePoint, tau float64) morton {
	var n, sx, sxx, sy, sxy float64
	for _, p := range ps {
		x := 1 / (float64(p.S) + tau)
		n++
		sx += x
		sxx += x * x
		sy += p.W
		sxy += x * p.W
	}
	det := n*sxx - sx*sx
	if n < 3 || det <= 1e-12*n*sxx {
		return morton{}
	}
	f := morton{tau: tau}
	f.wp = (n*sxy - sx*sy) / det
	f.cp = (sy - f.wp*sx) / n
	f.ok = f.cp > 0 && f.wp > 0
	s2 := f.sse(ps) / (n - 2)
	f.cpSE, f.wpSE = math.Sqrt(s2*sxx/det), math.Sqrt(s2*n/det)
	f.s2, f.n, f.sx, f.sxx, f.det = s2, n, sx, sxx, det
	return f
}

func (f morton) sse(ps []CurvePoint) float64 {
	var sum float64
	for _, p := range ps {
		r := p.W - f.at(float64(p.S))
		sum += r * r
	}
	return sum
}
