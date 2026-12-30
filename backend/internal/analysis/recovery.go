package analysis

import (
	"math"
	"sort"
)

// Recovery is how fast a rider's W′ comes back below CP, against Skiba's differential model (W′
// recovers toward full with time constant W′/(CP − P)): R 1 is that model, R 2 twice as fast.
// Population formulas for the recovery time constant disagree about 5× (Skiba 2012 against
// Bartram 2018) and failed to predict exhaustion in intermittent rides to task failure; a rider's
// own constant, fitted where they failed (W′ taken as 0 there), did (Welburn et al. 2026, EJAP).
// Rides mark no failure, but each one bounds the rate: a ride ridden is a ride the rider had the
// W′ for, so the slowest recovery that keeps its balance from going below zero is a floor under
// theirs. The hardest interval rides and races, ridden near empty, bring the floor up to the
// rider's own rate; easier rides bound it lower. The rate is the median of the bounds (the lower
// middle): half the rides that ran W′ low show at least it, so one ride with a faulty meter or
// efforts that don't fit together can't lift it, and an error leans to Skiba's rate, the safe side
// for a guard. R only rises from 1, and only on two rides' word: a recovery slower than the
// model's would need a failure to show it.
type Recovery struct {
	R      float64   `json:"r"`      // the rate used: the bounds' median, 1 until two rides show more
	Rides  int       `json:"rides"`  // the rides that bound it
	Bounds []float64 `json:"bounds"` // each one's floor, highest first
}

const (
	// RecoveryMax caps the rate (Bartram's elite riders recover about 2-2.6× the model's rate
	// between 50 and 200 W under CP); recoveryMin is the bisection's lower end.
	RecoveryMax, recoveryMin = 3.0, .25
	// recoveryTol: below −1 % of W′ counts as a breach for the bound (200 J of a 20 kJ W′: a
	// second at 200 W over CP; a meter's error is in the CP and W′ fitted from it too).
	recoveryTol = .01
	// recoveryDeep: a ride bounds the rate when the standard model has it at a quarter of W′ or
	// less; recoveryInstant stands for W′ back in full the moment power is under CP.
	recoveryDeep, recoveryInstant = .25, 1e9
	// RecoveryRides: the newest rides that bound it, the most the fit takes.
	RecoveryRides = 12
)

// balance runs the W′ balance at this recovery rate from full, into bal when it isn't nil, and
// returns its lowest point.
func (r *ride) balance(cp, wp, rate float64, bal []float64) float64 {
	w, low := wp, wp
	step := func(p, dt float64) {
		if p > cp {
			w -= (p - cp) * dt
		} else {
			w = wp - (wp-w)*math.Exp(-rate*(cp-p)*dt/wp)
		}
		w = min(w, wp)
	}
	for i := range r.n {
		dt := 1.0
		if i > 0 {
			dt = r.tS[i] - r.tS[i-1]
			if r.gap[i] {
				step(0, dt-1)
				dt = 1
			}
		}
		if p := r.power[i]; !math.IsNaN(p) {
			step(p, dt)
		}
		if bal != nil {
			bal[i] = w
		}
		low = min(low, w)
	}
	return low
}

// RecoveryBound is the slowest recovery rate (against the model's) that keeps this ride's W′
// balance from a breach, on the rider's CP and W′; ok false when the ride can't bound it: not on
// measured power, never deep enough under the standard model, held at any rate (one effort to
// near empty), or an effort past W′ with no recovery in it at all (then CP or W′ is off, not the
// rate).
func RecoveryBound(s Stream, cp, wp float64) (float64, bool) {
	r := prepare(s, Options{})
	if r.source != "measured" || cp <= 0 || wp <= 0 || r.balance(cp, wp, 1, nil) > recoveryDeep*wp {
		return 0, false
	}
	holds := func(rate float64) bool { return r.balance(cp, wp, rate, nil) >= -recoveryTol*wp }
	if !holds(recoveryInstant) {
		return 0, false
	}
	if holds(recoveryMin) {
		return 0, false // any rate would do: nothing to bound
	}
	if !holds(RecoveryMax) {
		return RecoveryMax, true
	}
	lo, hi := math.Log(recoveryMin), math.Log(RecoveryMax)
	for range 30 {
		if mid := (lo + hi) / 2; holds(math.Exp(mid)) {
			hi = mid
		} else {
			lo = mid
		}
	}
	return math.Exp(hi), true
}

// FitRecovery is the rider's rate from their rides' bounds: their median, the lower middle of an
// even count (two rides at the least), never under the model's 1 nor over RecoveryMax.
func FitRecovery(bounds []float64) Recovery {
	b := append([]float64(nil), bounds...)
	sort.Sort(sort.Reverse(sort.Float64Slice(b)))
	out := Recovery{R: 1, Rides: len(b), Bounds: make([]float64, len(b))}
	for i, x := range b {
		out.Bounds[i] = round(x, 2)
	}
	if len(b) >= 2 {
		out.R = round(min(RecoveryMax, max(1, b[len(b)/2])), 2)
	}
	return out
}

// RecoveryScore is the recovery rate held out ride by ride (openpack-api backtest): each ride that
// bounds the rate against the rate fitted from the rider's others (two at the least). A ride
// breaches at a rate under its bound (its balance goes past empty there).
type RecoveryScore struct {
	Rides        int `json:"rides"`        // rides that bound the rate
	Scored       int `json:"scored"`       // held out with at least two others to fit from
	BreachSkiba  int `json:"breachSkiba"`  // of those, past empty at Skiba's rate
	BreachFitted int `json:"breachFitted"` // and at the rate fitted from the others
}

// ScoreRecovery holds out each of a rider's bounds in turn. It can't count the other error, a
// rate too fast (the rider would have failed sooner), as rides mark no failure.
func ScoreRecovery(bounds []float64) RecoveryScore {
	out := RecoveryScore{Rides: len(bounds)}
	for i, b := range bounds {
		others := append(append([]float64(nil), bounds[:i]...), bounds[i+1:]...)
		if len(others) < 2 {
			continue
		}
		out.Scored++
		if b > 1 {
			out.BreachSkiba++
		}
		if b > FitRecovery(others).R {
			out.BreachFitted++
		}
	}
	return out
}

// Add sums scores across riders.
func (s RecoveryScore) Add(o RecoveryScore) RecoveryScore {
	return RecoveryScore{s.Rides + o.Rides, s.Scored + o.Scored, s.BreachSkiba + o.BreachSkiba, s.BreachFitted + o.BreachFitted}
}
