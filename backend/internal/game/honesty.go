package game

import (
	"math"
	"strconv"
	"strings"
)

// The honest-numbers check (src/shared/honesty.ts, line for line): is a ride's measured effort one
// a person can ride? Races count verified riders' numbers; the rider always sees why not.

// EffortSample is one second of a ride: measured power (W) and cadence (rpm) when a sensor gave them.
type EffortSample struct {
	T    float64
	P, C *float64
}

type HonestyFlag struct{ Rule, Detail string }

type Honesty struct {
	Measured, Verified bool
	Flags              []HonestyFlag
}

// Held power above these W/kg, or these watts at any weight, is beyond the world records (with a
// margin), for 5 s to 20 min.
var ceilings = [][3]float64{{5, 26, 2500}, {60, 12.5, 1500}, {300, 8, 750}, {1200, 7, 600}}

// shortestS is the shortest stretch judged (s): a second or two between pauses is a blip.
const shortestS = 3

const (
	spikeW        = 2600.0
	minMeasuredS  = 60
	stickyS       = 60
	stickyMinW    = 50.0
	noCadenceS    = 120.0
	noCadenceMinW = 150.0
	effortGapMs   = 3000.0
)

// effortWindow: a window or a stretch in words, as honesty.ts says it ("3 min 28 s" for one of odd
// length).
func effortWindow(s float64) string {
	if s < 60 {
		return jsNumber(s) + "-second"
	}
	if r := math.Mod(s, 60); r != 0 {
		return jsNumber(math.Floor(s/60)) + " min " + jsNumber(r) + " s"
	}
	return jsNumber(s/60) + "-minute"
}

// jsNumber writes a number as JavaScript's String(n) does for ordinary values.
func jsNumber(v float64) string { return strconv.FormatFloat(v, 'f', -1, 64) }

// toFixed1 is JavaScript's n.toFixed(1): the exact value rounded to one decimal, a tie going up.
func toFixed1(v float64) string {
	neg := v < 0
	exact := strconv.FormatFloat(math.Abs(v), 'f', 40, 64)
	dot := strings.IndexByte(exact, '.')
	whole, frac := exact[:dot], exact[dot+1:]
	n, _ := strconv.ParseInt(whole+frac[:1], 10, 64)
	if frac[1] >= '5' {
		n++
	}
	out := strconv.FormatInt(n/10, 10) + "." + strconv.FormatInt(n%10, 10)
	if neg && n != 0 {
		out = "-" + out
	}
	return out
}

// CheckEffort judges a ride's measured effort; minMeasured is the seconds of sensor power needed
// to judge (a short race passes fewer than minMeasuredS).
func CheckEffort(samples []EffortSample, weightKg float64, weightChanged bool, minMeasured int) Honesty {
	var flags []HonestyFlag
	var measured []EffortSample
	for _, s := range samples {
		if s.P != nil {
			measured = append(measured, s)
		}
	}
	if len(measured) < minMeasured {
		return Honesty{}
	}
	var stretches [][]EffortSample
	var run []EffortSample
	for _, s := range measured {
		if len(run) > 0 && s.T-run[len(run)-1].T > effortGapMs {
			stretches = append(stretches, run)
			run = nil
		}
		run = append(run, s)
	}
	if len(run) > 0 {
		stretches = append(stretches, run)
	}

	for _, c := range ceilings {
		seconds, wkg, watts := int(c[0]), c[1], c[2]
		best := 0.0
		for _, r := range stretches {
			if len(r) < seconds {
				continue
			}
			sum := 0.0
			for i := range r {
				sum += *r[i].P
				if i >= seconds {
					sum -= *r[i-seconds].P
				}
				if i >= seconds-1 {
					best = math.Max(best, sum/float64(seconds))
				}
			}
		}
		if best/weightKg >= wkg || best >= watts {
			flags = append(flags, HonestyFlag{"power", effortWindow(c[0]) + " power of " + jsNumber(jsRound(best)) + " W (" + toFixed1(best/weightKg) + " W/kg at " + jsNumber(jsRound(weightKg)) + " kg) is more than anyone has held."})
			break
		}
	}

	// A stretch shorter than a window (a short race, an effort between pauses) is judged on its own
	// length, against the limit between the windows either side of it (log-linear in time).
	powerFlagged := false
	for _, f := range flags {
		if f.Rule == "power" {
			powerFlagged = true
		}
	}
	// One of 3 or 4 s (a sprint between a few keyboard seconds) meets the 5-second limit itself.
	if !powerFlagged {
		for _, r := range stretches {
			k := -1
			for i, c := range ceilings {
				if c[0] > float64(len(r)) {
					k = i
					break
				}
			}
			if k < 0 || (k == 0 && len(r) < shortestS) {
				continue
			}
			limit := func(j int) float64 {
				if k == 0 {
					return ceilings[0][j]
				}
				s0, w0, s1, w1 := ceilings[k-1][0], ceilings[k-1][j], ceilings[k][0], ceilings[k][j]
				return math.Exp(math.Log(w0) + (math.Log(w1)-math.Log(w0))*(math.Log(float64(len(r)))-math.Log(s0))/(math.Log(s1)-math.Log(s0)))
			}
			sum := 0.0
			for _, s := range r {
				sum += *s.P
			}
			mean := sum / float64(len(r))
			if mean/weightKg >= limit(1) || mean >= limit(2) {
				flags = append(flags, HonestyFlag{"power", effortWindow(float64(len(r))) + " power of " + jsNumber(jsRound(mean)) + " W (" + toFixed1(mean/weightKg) + " W/kg at " + jsNumber(jsRound(weightKg)) + " kg) is more than anyone has held."})
				break
			}
		}
	}

	peak := math.Inf(-1)
	for _, s := range measured {
		peak = math.Max(peak, *s.P)
	}
	if peak > spikeW {
		flags = append(flags, HonestyFlag{"spike", "A reading of " + jsNumber(jsRound(peak)) + " W: a sensor glitch, or not a person."})
	}

	for _, r := range stretches {
		same, flagged := 1, false
		for i := 1; i < len(r) && !flagged; i++ {
			still := !(r[i].C != nil && *r[i].C > 0)
			if *r[i].P == *r[i-1].P && *r[i].P >= stickyMinW && still {
				same++
			} else {
				same = 1
			}
			if same >= stickyS {
				flags = append(flags, HonestyFlag{"sticky", "Power stayed at exactly " + jsNumber(*r[i].P) + " W for a minute with the pedals still."})
				flagged = true
			}
		}
		if flagged {
			break
		}
	}

	pedalled := false
	for _, s := range measured {
		if s.C != nil && *s.C > 0 {
			pedalled = true
			break
		}
	}
	if pedalled {
		zero := 0.0
		for i := 1; i < len(measured); i++ {
			s := measured[i]
			dt := (s.T - measured[i-1].T) / 1000
			if s.C != nil && *s.C == 0 && *s.P >= noCadenceMinW && dt <= effortGapMs/1000 {
				zero += dt
			} else {
				zero = 0
			}
			if zero >= noCadenceS {
				flags = append(flags, HonestyFlag{"cadence", jsNumber(noCadenceMinW) + " W or more for two minutes at 0 rpm."})
				break
			}
		}
	}

	if weightChanged {
		flags = append(flags, HonestyFlag{"weight", "Your weight changed during the ride."})
	}
	return Honesty{Measured: true, Verified: len(flags) == 0, Flags: flags}
}
