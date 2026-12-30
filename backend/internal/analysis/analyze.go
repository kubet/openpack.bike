package analysis

import (
	"fmt"
	"math"
	"slices"
	"strconv"
	"time"
)

// AlgoVersion changes whenever the analysis would give different numbers for the same ride, so
// stored analyses know to be worked out again.
const AlgoVersion = 13

const (
	gravity       = 9.80665
	gapS          = 2.5     // a step longer than this is a pause (or lost samples): never bridged
	maxFillS      = 3       // power dropouts this short are filled in a straight line
	defaultWPrime = 20000.0 // J, the W′ assumed when the rider has no model
)

// Options are what the analysis knows of the rider beyond the stream.
type Options struct {
	FTP    float64 // W; 0 = unknown. Overrides meta.ftp when set.
	CP     float64 // critical power from the rider's model (W); 0 = unknown
	WPrime float64 // W′ from the rider's model (J); 0 = unknown
	// Recovery is the rider's W′ recovery rate against Skiba's model (recovery.go); 0 = 1.
	Recovery float64
	Now      time.Time // when the analysis is made, stamped on it
}

// Analysis is everything worked out from one ride. Energies are in kJ, distances in m, times in s
// (from the first sample), speeds in m/s.
type Analysis struct {
	Version    int        `json:"version"`
	AnalyzedAt int64      `json:"analyzedAt,omitempty"` // Unix ms
	Summary    Summary    `json:"summary"`
	Zones      Zones      `json:"zones"`
	Curve      []MaxPoint `json:"curve,omitempty"`
	Efforts    []Effort   `json:"efforts,omitempty"`
	WBal       *WBal      `json:"wbal,omitempty"`
	// Best 5 and 20 minutes from each threshold of work done (durability.go).
	Durability []DurabilityPoint `json:"durability,omitempty"`
	Energy     Energy            `json:"energy"`
	Climbs     []Climb           `json:"climbs"`
	Series     Series            `json:"series"`
	Quality    Quality           `json:"quality"`
	// The session ridden (Stream Meta.Session): letters, digits and dashes, at most 80.
	Session string `json:"session,omitempty"`
}

type Summary struct {
	ElapsedS  float64  `json:"elapsedS"` // first to last sample, pauses included
	MovingS   float64  `json:"movingS"`  // seconds moving (over 0.5 m/s, as the game counts)
	DistanceM float64  `json:"distanceM"`
	ClimbM    float64  `json:"climbM"`
	AvgSpeed  float64  `json:"avgSpeed"` // over moving time
	MaxSpeed  float64  `json:"maxSpeed"`
	Power     Power    `json:"power"`
	HR        *HR      `json:"hr,omitempty"`
	Cadence   *Cadence `json:"cadence,omitempty"`
}

// Power sums up the ride's power. Avg, Max and KJ come from the power meter (or wheel-speed
// estimate) when the ride has one, else from the keyboard power the game used. NP, IF, TSS and VI
// need real power and are left out (zero) for a keyboard ride.
type Power struct {
	Source    string  `json:"source"` // measured, mixed (measured with a tenth or more on the keyboard), estimated, keyboard or none
	Avg       float64 `json:"avg"`
	NP        float64 `json:"np,omitempty"`
	Max       float64 `json:"max"`
	KJ        float64 `json:"kj"`
	WKg       float64 `json:"wkg"`
	IF        float64 `json:"if,omitempty"`
	TSS       float64 `json:"tss,omitempty"`
	VI        float64 `json:"vi,omitempty"`
	FTP       float64 `json:"ftp,omitempty"`
	FTPSource string  `json:"ftpSource"` // set or none
	// S: the moving seconds pedalled with power (a trainer's, a power meter's or a wheel-speed
	// estimate; not the keyboard's): the time a ride's load is counted over, with an FTP set or not.
	S int `json:"s,omitempty"`
}

type HR struct {
	Avg        float64     `json:"avg"`
	Max        float64     `json:"max"`
	EF         float64     `json:"ef,omitempty"` // efficiency factor: NP over average heart rate
	Decoupling *Decoupling `json:"decoupling,omitempty"`
}

// Decoupling is Friel's aerobic decoupling (Pa:HR): how much less power each heartbeat bought in
// the second half of the ride than in the first. Applies says whether the ride was steady and
// long enough for the number to mean anything; Why says what was missing.
type Decoupling struct {
	Pct     float64 `json:"pct"`
	Applies bool    `json:"applies"`
	Why     string  `json:"why,omitempty"`
}

type Cadence struct {
	Avg float64 `json:"avg"` // while pedalling (zeros left out)
	Max float64 `json:"max"`
}

// Zones are seconds spent in each power zone (Coggan's seven, by % of FTP) and heart-rate zone
// (five, by % of maximum heart rate). Either is left out when its threshold is unknown.
type Zones struct {
	Power []Zone `json:"power,omitempty"`
	HR    []Zone `json:"hr,omitempty"`
}

type Zone struct {
	Zone    int     `json:"zone"`
	Low     float64 `json:"low"`
	High    float64 `json:"high,omitempty"` // 0: no upper bound
	Seconds int     `json:"seconds"`
}

// Quality says how much of the stream was missing or put right.
type Quality struct {
	Samples             int      `json:"samples"`
	GapSeconds          float64  `json:"gapSeconds"`          // time in pauses and lost samples
	PowerDropoutSeconds int      `json:"powerDropoutSeconds"` // seconds of a power ride with no reading
	SpikesFixed         int      `json:"spikesFixed"`
	HRDropoutSeconds    int      `json:"hrDropoutSeconds"` // between the first and last reading
	CleanedFrom         []string `json:"cleanedFrom"`
}

// ride is a stream prepared for analysis.
type ride struct {
	Stream
	n      int
	mass   float64   // rider and bike, kg
	tS     []float64 // seconds since the first sample
	dt     []float64 // seconds ridden in the step ending at each sample (0 at the first)
	gap    []bool    // the step ending at each sample spans a pause
	power  []float64 // p with spikes fixed and short dropouts filled, NaN where there is none
	ridden []float64 // the altitude as ridden: a jump's step left out (ownHeights)
	source string
	phys   bool // the power is real (measured or estimated), so physiology metrics apply
	ftp    float64
	q      Quality
}

// Analyze works out a ride. s should come from ParseStream (or be as valid). FTP comes from opt
// when set, else from the stream; W′ balance uses opt's CP and W′ when both are known, else
// CP = FTP and W′ = 20 kJ.
func Analyze(s Stream, opt Options) Analysis {
	a := Analysis{Version: AlgoVersion, Climbs: []Climb{}, Session: sessionID(s.Meta.Session)}
	if !opt.Now.IsZero() {
		a.AnalyzedAt = opt.Now.UnixMilli()
	}
	if len(s.T) == 0 {
		a.Quality.CleanedFrom = []string{}
		return a
	}
	r := prepare(s, opt)
	a.Summary = r.summary()
	a.Zones = r.zones()
	var bal []float64
	if r.phys {
		mm := r.meanMax()
		a.Curve, a.Efforts, a.Durability = mm.curve(), r.efforts(mm), r.durability(mm)
		a.WBal, bal = r.wbal(opt)
	}
	a.Energy = r.energy()
	a.Climbs = r.climbs()
	a.Series = r.series(bal)
	a.Quality = r.quality()
	return a
}

func prepare(s Stream, opt Options) *ride {
	n := len(s.T)
	for _, c := range s.columns() {
		if len(*c.col) != n {
			*c.col = nulls(n) // a column left out of a stream built in code
		}
	}
	if s.Meta.Rho == 0 {
		s.Meta.Rho = defaultRho
	}
	r := &ride{Stream: s, n: n, mass: s.Meta.WeightKg + s.Meta.BikeKg, ftp: s.Meta.FTP}
	if opt.FTP > 0 {
		r.ftp = opt.FTP
	}
	r.q.Samples = n
	r.tS, r.dt, r.gap = make([]float64, n), make([]float64, n), make([]bool, n)
	for i := range n {
		r.tS[i] = (s.T[i] - s.T[0]) / 1000
		if i == 0 {
			continue
		}
		// A sample after a pause covers one second of riding: its power is the mean over the
		// second before it.
		step := r.tS[i] - r.tS[i-1]
		r.dt[i] = step
		if step > gapS {
			r.gap[i], r.dt[i] = true, 1
			r.q.GapSeconds += step - 1
		}
	}
	r.ridden = r.ownHeights()
	r.source = powerSource(s)
	r.phys = r.source == "measured" || r.source == "mixed" || r.source == "estimated"
	r.power = nulls(n)
	if r.phys {
		r.cleanPower()
	}
	return r
}

// jumpM: the most the route station and the ride distance part in a second's step by rounding and
// a held ride's last metres (braking to a stop while paused counts no distance).
const jumpM = 5

// ownHeights is the altitude as ridden: a step in which the game moved the rider (a race's grid, a
// teleport) changes the height but not the ride distance, as the summary counts neither, and is
// left out, so climbing, its energy and the climbs are the road's. (Ride Lab said 330 m climbed
// where the summary said 7, for a rider the grid put up on a rim road.) A jump is a step where the
// route station moved more than jumpM, or half the distance ridden, apart from it (round a loop's
// line). Streams without stations (all 0) keep every step.
func (r *ride) ownHeights() []float64 {
	out := slices.Clone(r.Alt)
	if !slices.ContainsFunc(r.S, func(x float64) bool { return x != 0 }) {
		return out
	}
	L := r.Meta.RouteLength
	for i := 1; i < r.n; i++ {
		ds, dd := r.S[i]-r.S[i-1], r.D[i]-r.D[i-1]
		if r.Meta.Closed && L > 0 {
			ds = math.Mod(ds+1.5*L, L) - L/2
		}
		step := r.Alt[i] - r.Alt[i-1]
		if math.Abs(ds-dd) > max(jumpM, dd/2) {
			step = 0
		}
		out[i] = out[i-1] + step
	}
	return out
}

// powerSource names where most of the ride's power came from, counting the seconds with any power:
// the power meter's, "measured" while the keyboard had under a tenth of them (the account's rule,
// MeasuredShare: a few keyboard seconds while a sensor reconnects leave a measured ride measured)
// and "mixed" past that (its physiology still comes from the measured seconds alone), else
// estimated from wheel speed or the keyboard, whichever there was more of.
func powerSource(s Stream) string {
	var t, e, k int
	for i := range len(s.Src) {
		if !(s.SP[i] > 0 || s.P[i] > 0) {
			continue
		}
		switch s.Src[i] {
		case 't':
			t++
		case 'e':
			e++
		case 'k':
			k++
		}
	}
	switch total := t + e + k; {
	case total == 0:
		return "none"
	case t >= e && t >= k:
		if MeasuredShare(s) < MinMeasuredShare {
			return "mixed"
		}
		return "measured"
	case e >= k:
		return "estimated"
	}
	return "keyboard"
}

// MeasuredShare is the share of the ride's pedalled seconds (any power) whose power came from a
// trainer or power meter, measured or estimated from wheel speed, not the keyboard; 0 with none.
// MinMeasuredShare: the share of a ride's pedalled seconds on a trainer or power meter that makes
// it a measured ride (the account's rule for badges and the rider's apps, api/me.go).
const MinMeasuredShare = 0.9

func MeasuredShare(s Stream) float64 {
	var on, k int
	for i := range len(s.Src) {
		if !(s.SP[i] > 0 || s.P[i] > 0) {
			continue
		}
		switch s.Src[i] {
		case 't', 'e':
			on++
		case 'k':
			on++
			k++
		}
	}
	if on == 0 {
		return 0
	}
	return float64(on-k) / float64(on)
}

// Part is how much of a ride's moving time, distance and climb was ridden in some of its seconds,
// each as a share of the ride's (1 when the ride has none of it).
type Part struct{ MovingS, DistanceM, ClimbM float64 }

// MeasuredPart is the part of the ride ridden in its seconds on a trainer or power meter (src t or
// e, as MeasuredShare counts a second; a coasting second keeps its source), counted as the summary
// counts the whole: what a measured ride adds to the badges (api/me.go).
func MeasuredPart(s Stream) Part {
	if len(s.T) < 2 {
		return Part{1, 1, 1}
	}
	r := prepare(s, Options{})
	var on, all [3]float64
	for i := 1; i < r.n; i++ {
		step := [3]float64{0, r.D[i] - r.D[i-1], rise(r.ridden, i)}
		if r.moving(i) {
			step[0] = r.dt[i]
		}
		measured := i < len(r.Src) && r.Src[i] != 'k'
		for k := range step {
			all[k] += step[k]
			if measured {
				on[k] += step[k]
			}
		}
	}
	share := func(k int) float64 {
		if all[k] <= 0 {
			return 1
		}
		return on[k] / all[k]
	}
	return Part{share(0), share(1), share(2)}
}

// cleanPower copies p into r.power (on a measured ride, its power meter's seconds alone: a basic
// trainer's watts guessed from wheel speed stay out of its curve, NP and work, as the keyboard's
// do; 500 W of guess made a measured ride's best 5 min), replacing spikes (a reading above both 30 W/kg and the median
// of the 11 seconds around it plus 500 W, for at most 2 s) with that median, and filling dropouts
// of up to 3 s inside a stretch in a straight line.
func (r *ride) cleanPower() {
	copy(r.power, r.P)
	limit := 30 * r.Meta.WeightKg
	var meds []float64
	for i := 0; i < r.n; i++ {
		if !(r.P[i] > limit) {
			continue
		}
		j := i
		meds = meds[:0]
		for j < r.n && r.P[j] > limit {
			m := median11(r.P, j)
			if !(r.P[j] > m+500) {
				break
			}
			meds = append(meds, m)
			j++
		}
		if len(meds) > 0 && len(meds) <= 2 {
			copy(r.power[i:], meds)
			r.q.SpikesFixed++
		}
		i = max(i, j-1)
	}
	if r.source == "measured" || r.source == "mixed" {
		for i := 0; i < r.n && i < len(r.Src); i++ {
			if r.Src[i] == 'e' {
				r.power[i] = math.NaN()
			}
		}
	}
	for i := 0; i < r.n; i++ {
		if !math.IsNaN(r.power[i]) {
			continue
		}
		j := i
		for j < r.n && math.IsNaN(r.power[j]) {
			j++
		}
		r.q.PowerDropoutSeconds += j - i
		if i > 0 && j < r.n && j-i <= maxFillS && !slices.Contains(r.gap[i:j+1], true) {
			a, b := r.power[i-1], r.power[j]
			for k := i; k < j; k++ {
				r.power[k] = a + (b-a)*float64(k-i+1)/float64(j-i+1)
			}
		}
		i = j
	}
}

// median11 is the median of the readings in the 11 samples centred on i.
func median11(p []float64, i int) float64 {
	var buf [11]float64
	w := buf[:0]
	for k := max(0, i-5); k <= min(len(p)-1, i+5); k++ {
		if !math.IsNaN(p[k]) {
			w = append(w, p[k])
		}
	}
	slices.Sort(w)
	if len(w)%2 == 1 {
		return w[len(w)/2]
	}
	return (w[len(w)/2-1] + w[len(w)/2]) / 2
}

func (r *ride) summary() Summary {
	var s Summary
	s.ElapsedS = round(r.tS[r.n-1], 1)
	s.DistanceM = round(r.D[r.n-1]-r.D[0], 1)
	moving := r.movingS()
	s.MovingS = round(moving, 1)
	if moving > 0 {
		s.AvgSpeed = round((r.D[r.n-1]-r.D[0])/moving, 2)
	}
	s.MaxSpeed = round(slices.Max(r.V), 2)
	s.ClimbM = round(climbed(r.ridden), 1)
	s.Power = r.powerSummary()
	s.HR = r.hrSummary(s.Power)
	s.Cadence = cadence(r.Cad)
	return s
}

// moving: the rider was moving at sample i, over 0.5 m/s as the game's moving time counts (a stream
// without speed: its distance grew). Stopped without pausing (braked to a stop, coasted to rest),
// the seconds go on being recorded: they are in no average, as the ride's summary has none of them.
func (r *ride) moving(i int) bool {
	if i < len(r.V) && !math.IsNaN(r.V[i]) {
		return r.V[i] > .5
	}
	if i == 0 || i >= len(r.D) {
		return true
	}
	return r.D[i] > r.D[i-1]
}

func (r *ride) movingS() float64 {
	var sum float64
	for i := 1; i < r.n; i++ {
		if r.moving(i) {
			sum += r.dt[i]
		}
	}
	return sum
}

// climbed adds up the rises in altitude, every one, as the ride's page counts its climb. (A 3-sample
// median clipped each top of a road that rises and dips within seconds: Ride Lab said 3,263 m of a
// real-terrain route where the page said 3,387. The game's heights are the road's: no bad readings.)
func climbed(alt []float64) float64 {
	var sum float64
	for i := 1; i < len(alt); i++ {
		sum += rise(alt, i)
	}
	return sum
}

// rise is the climb in the step ending at sample i.
func rise(alt []float64, i int) float64 {
	return max(0, alt[i]-alt[i-1])
}

func (r *ride) powerSummary() Power {
	p := Power{Source: r.source, FTPSource: "none"}
	if r.ftp > 0 {
		p.FTP, p.FTPSource = round(r.ftp, 0), "set"
	}
	// Over the moving seconds (moving): a stop's zeros made the ride page's average 170 W where its
	// summary said 194.
	src := r.SP
	if r.phys {
		src = r.power
	}
	var vals []float64
	for i, x := range src {
		if !math.IsNaN(x) && r.moving(i) {
			vals = append(vals, x)
		}
	}
	if len(vals) == 0 {
		return p
	}
	var sum float64
	for _, x := range vals {
		sum += x
	}
	avg := sum / float64(len(vals))
	p.Avg, p.Max, p.KJ = round(avg, 1), round(slices.Max(vals), 1), round(sum/1000, 1)
	p.WKg = round(avg/r.Meta.WeightKg, 2)
	if !r.phys {
		return p
	}
	np := r.normalizedPower()
	p.NP = round(np, 1)
	if avg > 0 {
		p.VI = round(np/avg, 3)
	}
	for i := 0; i < r.n && i < len(r.Src); i++ {
		if (r.Src[i] == 't' || r.Src[i] == 'e') && !math.IsNaN(r.P[i]) && r.moving(i) {
			p.S++
		}
	}
	if r.ftp > 0 && np > 0 {
		in := np / r.ftp
		p.IF = round(in, 3)
		p.TSS = round(float64(p.S)*np*in/(r.ftp*3600)*100, 1)
	}
	return p
}

// normalizedPower is Coggan's NP: the fourth root of the mean fourth power of the 30-second rolling
// average, over 1-second samples. It is 0 for under 30 seconds of power.
func normalizedPower(p []float64) float64 {
	if len(p) < 30 {
		return 0
	}
	var sum, acc float64
	for i, x := range p {
		sum += x
		if i >= 30 {
			sum -= p[i-30]
		}
		if i >= 29 {
			a := sum / 30
			acc += a * a * a * a
		}
	}
	return math.Pow(acc/float64(len(p)-29), 0.25)
}

// normalizedPower is the ride's NP over its stretches of power, their moving seconds: a 30-second
// window never spans a pause, a gap in the recording or keyboard seconds (as the power curve's
// runs, meanMax).
func (r *ride) normalizedPower() float64 {
	var acc float64
	windows := 0
	var p []float64
	for _, run := range r.meanMax().runs {
		// Its moving seconds (a stop within it closes up, as the game's NP counts moving ticks).
		p = p[:0]
		for i := run[0]; i < run[1]; i++ {
			if r.moving(i) {
				p = append(p, r.power[i])
			}
		}
		var sum float64
		for i, x := range p {
			sum += x
			if i >= 30 {
				sum -= p[i-30]
			}
			if i >= 29 {
				a := sum / 30
				acc += a * a * a * a
				windows++
			}
		}
	}
	if windows == 0 {
		return 0
	}
	return math.Pow(acc/float64(windows), 0.25)
}

// whileMoving is x with the seconds the rider wasn't moving left out (NaN): a stop's heart rate
// and zero watts are no riding (EF read 1.62 for 1.53, "How you ride" counted a stop as easy).
func (r *ride) whileMoving(x []float64) []float64 {
	out := make([]float64, len(x))
	for i, v := range x {
		if r.moving(i) {
			out[i] = v
		} else {
			out[i] = math.NaN()
		}
	}
	return out
}

func (r *ride) hrSummary(pw Power) *HR {
	vals := present(r.whileMoving(r.HR))
	if len(vals) == 0 {
		return nil
	}
	var sum float64
	for _, x := range vals {
		sum += x
	}
	avg := sum / float64(len(vals))
	h := &HR{Avg: round(avg, 1), Max: round(peakHR(r.HR), 0)}
	if pw.NP > 0 && avg > 0 {
		h.EF = round(pw.NP/avg, 3)
	}
	if r.phys {
		h.Decoupling = r.decoupling(pw)
	}
	return h
}

// decoupling compares power per heartbeat in the two halves of the moving time after the first
// 10 minutes (Friel's Pa:HR).
func (r *ride) decoupling(pw Power) *Decoupling {
	var moving, withHR float64
	for i := 1; i < r.n; i++ {
		if r.D[i] > r.D[i-1] {
			moving += r.dt[i]
			if !math.IsNaN(r.HR[i]) {
				withHR += r.dt[i]
			}
		}
	}
	total := moving - 600
	if total <= 0 {
		return nil
	}
	var skipped float64
	var p, h [2]float64
	var np, nh [2]int
	for i := 1; i < r.n; i++ {
		if r.D[i] <= r.D[i-1] {
			continue
		}
		skipped += r.dt[i]
		if skipped <= 600 {
			continue
		}
		half := 0
		if skipped-600 > total/2 {
			half = 1
		}
		if x := r.power[i]; !math.IsNaN(x) {
			p[half] += x
			np[half]++
		}
		if x := r.HR[i]; !math.IsNaN(x) && x > 0 {
			h[half] += x
			nh[half]++
		}
	}
	if np[0] == 0 || np[1] == 0 || nh[0] == 0 || nh[1] == 0 || p[0] == 0 {
		return nil
	}
	first := p[0] / float64(np[0]) / (h[0] / float64(nh[0]))
	second := p[1] / float64(np[1]) / (h[1] / float64(nh[1]))
	d := &Decoupling{Pct: round((first-second)/first*100, 1)}
	switch {
	case moving < 45*60:
		d.Why = "needs at least 45 minutes of moving time"
	case pw.VI > 1.05:
		d.Why = "the power was too uneven (VI above 1.05) to compare the halves"
	case pw.IF > 0 && (pw.IF < 0.6 || pw.IF > 0.8):
		d.Why = "the intensity was outside the steady aerobic range (IF 0.6 to 0.8)"
	case withHR < 0.9*moving:
		d.Why = "heart rate was missing for more than 10 % of the ride"
	default:
		d.Applies = true
	}
	return d
}

func cadence(c []float64) *Cadence {
	var sum, top float64
	var n int
	for _, x := range c {
		if x > 0 {
			sum += x
			n++
			top = max(top, x)
		}
	}
	if n == 0 {
		return nil
	}
	return &Cadence{Avg: round(sum/float64(n), 0), Max: round(top, 0)}
}

// Coggan's power levels by % of FTP, and heart-rate zones by % of maximum heart rate (the upper
// bound of each zone but the last).
var (
	powerZoneTops = []float64{55, 75, 90, 105, 120, 150}
	hrZoneTops    = []float64{60, 70, 80, 90}
)

func (r *ride) zones() Zones {
	var z Zones
	if r.phys && r.ftp > 0 {
		z.Power = zoneSeconds(r.whileMoving(r.power), r.ftp, powerZoneTops, true)
	}
	if r.Meta.HRMax > 0 && len(present(r.HR)) > 0 {
		z.HR = zoneSeconds(r.whileMoving(r.HR), r.Meta.HRMax, hrZoneTops, false)
	}
	return z
}

// zoneSeconds counts the samples in each zone. A value on a boundary belongs to the lower power
// zone (Coggan's 56–75 % starts above 55 %) but to the upper heart-rate zone (60–70 % starts at 60 %).
func zoneSeconds(x []float64, ref float64, tops []float64, topInclusive bool) []Zone {
	zs := make([]Zone, len(tops)+1)
	for i := range zs {
		zs[i].Zone = i + 1
		if i > 0 {
			zs[i].Low = round(tops[i-1]*ref/100, 1)
		}
		if i < len(tops) {
			zs[i].High = round(tops[i]*ref/100, 1)
		}
	}
	for _, v := range x {
		if math.IsNaN(v) {
			continue
		}
		pct, k := v*100/ref, 0
		for k < len(tops) && (pct > tops[k] || (!topInclusive && pct == tops[k])) {
			k++
		}
		zs[k].Seconds++
	}
	return zs
}

func (r *ride) quality() Quality {
	q := r.q
	q.GapSeconds = round(q.GapSeconds, 1)
	first, last := -1, -1
	for i, x := range r.HR {
		if !math.IsNaN(x) {
			if first < 0 {
				first = i
			}
			last = i
		}
	}
	for i := max(first, 0); i < last; i++ {
		if math.IsNaN(r.HR[i]) {
			q.HRDropoutSeconds++
		}
	}
	notes := []string{}
	if q.GapSeconds > 0 {
		notes = append(notes, fmt.Sprintf("Left out %s s of pauses; no stretch of power is bridged across one.", strconv.FormatFloat(q.GapSeconds, 'f', -1, 64)))
	}
	if q.SpikesFixed > 0 {
		notes = append(notes, fmt.Sprintf("Replaced %d power spikes with the median of the 11 seconds around them.", q.SpikesFixed))
	}
	if q.PowerDropoutSeconds > 0 {
		filled := 0
		for i, x := range r.P {
			if math.IsNaN(x) && !math.IsNaN(r.power[i]) {
				filled++
			}
		}
		if filled > 0 {
			notes = append(notes, fmt.Sprintf("Filled %d s of power dropouts of 3 s or less in a straight line.", filled))
		}
		if left := q.PowerDropoutSeconds - filled; left > 0 {
			notes = append(notes, fmt.Sprintf("Power was missing for %d s; those seconds are left out of power numbers.", left))
		}
	}
	if q.HRDropoutSeconds > 0 {
		notes = append(notes, fmt.Sprintf("Heart rate was missing for %d s.", q.HRDropoutSeconds))
	}
	q.CleanedFrom = notes
	return q
}

// peakHRSeconds: a ride's highest heart rate is the highest held this many readings in a row, not one
// reading (a dry strap's spike would be offered as the rider's max).
const peakHRSeconds = 5

// peakHR is the highest heart rate held for peakHRSeconds readings in a row (the lowest of each such
// stretch, the best of those): a spike of a few readings is no peak; with no such stretch, the
// highest reading.
func peakHR(hr []float64) float64 {
	best, run := 0.0, 0
	for i, v := range hr {
		if math.IsNaN(v) {
			run = 0
			continue
		}
		run++
		if run >= peakHRSeconds {
			best = max(best, slices.Min(hr[i-peakHRSeconds+1:i+1]))
		}
	}
	if best == 0 {
		return slices.Max(present(hr))
	}
	return best
}

// present returns the values that are not NaN.
func present(x []float64) []float64 {
	out := make([]float64, 0, len(x))
	for _, v := range x {
		if !math.IsNaN(v) {
			out = append(out, v)
		}
	}
	return out
}

// round rounds to the given decimals; NaN and ±Inf become 0 so the result always encodes as JSON.
func round(x float64, decimals int) float64 {
	if math.IsNaN(x) || math.IsInf(x, 0) {
		return 0
	}
	p := math.Pow10(decimals)
	return math.Round(x*p) / p
}

// Num is a chart value, rounded to two decimals, written as null when it is NaN (no data).
type Num float64

func (x Num) MarshalJSON() ([]byte, error) {
	f := float64(x)
	if math.IsNaN(f) || math.IsInf(f, 0) {
		return []byte("null"), nil
	}
	return strconv.AppendFloat(nil, math.Round(f*100)/100, 'f', -1, 64), nil
}

// sessionID keeps a session id that is one (lower-case letters, digits, dashes; at most 80), else "".
func sessionID(id string) string {
	if len(id) > 80 {
		return ""
	}
	for _, c := range id {
		if !(c >= 'a' && c <= 'z' || c >= '0' && c <= '9' || c == '-') {
			return ""
		}
	}
	return id
}
