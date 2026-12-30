package analysis

import (
	"math"
	"sort"
)

// Climb is a sustained rise the ride went up. Distances are ride distance (m); AvgGrade is in %.
type Climb struct {
	StartD   float64 `json:"startD"`
	EndD     float64 `json:"endD"`
	LengthM  float64 `json:"lengthM"`
	GainM    float64 `json:"gainM"`
	AvgGrade float64 `json:"avgGrade"`
	Category string  `json:"category"` // HC, 1 to 4, or "" (uncategorised)
	TimeS    float64 `json:"timeS"`
	VAM      float64 `json:"vam"`      // metres climbed an hour
	AvgPower float64 `json:"avgPower"` // measured or estimated power; 0 when the ride has none
	WKg      float64 `json:"wkg"`
	// FerrariWKg is the power the climb's VAM implies by Ferrari's rule of thumb, VAM / (200 + 10 × grade %).
	FerrariWKg float64 `json:"ferrariWkg"`
}

// Climb detection, on the ride's own altitude against distance.
const (
	climbStepM    = 10.0 // profile resolution
	climbSmoothM  = 50.0 // moving-average window
	climbingGrade = 0.02 // a step at least this steep is climbing
	climbMinGrade = 0.03
	climbMinM     = 300.0
	climbMinGainM = 15.0
	dipMaxDropM   = 10.0 // a climb carries on through a dip that loses at most this much height
	dipMaxM       = 200.0
	maxProfile    = 200000 // profile points at most; longer rides get a coarser step
)

// climbs finds stretches averaging at least 3 % over at least 300 m and 15 m of gain: runs of
// climbing steps on the smoothed profile, carried through easier stretches up to 200 m long that
// lose at most 10 m from the high point, ending at the top. Smoothing only finds them: the gain is
// the altitude as ridden at the two ends, which smoothing would shave off a short ramp.
func (r *ride) climbs() []Climb {
	out := []Climb{}
	d0, total := r.D[0], r.D[r.n-1]-r.D[0]
	if total < climbMinM {
		return out
	}
	step := max(climbStepM, total/maxProfile)
	alt, h := r.profile(step)
	rt := r.movingTime()
	k := len(h)
	climbing := func(i int) bool { return h[i+1]-h[i] >= climbingGrade*step }
	for i := 0; i < k-1; {
		if !climbing(i) {
			i++
			continue
		}
		start, top := i, i+1
		for j := i + 1; j < k-1; {
			if climbing(j) {
				j++
				if h[j] > h[top] {
					top = j
				}
				continue
			}
			resume := -1
			for g := j; g < k-1 && float64(g-j) <= dipMaxM/step && h[g] >= h[top]-dipMaxDropM; g++ {
				if climbing(g) {
					resume = g
					break
				}
			}
			if resume < 0 {
				break
			}
			j = resume
		}
		next := top
		// Smoothing blurs the foot and the top: trim steps that are not climbing as ridden.
		for start < top && alt[start+1]-alt[start] < climbingGrade*step {
			start++
		}
		for top > start && alt[top]-alt[top-1] < climbingGrade*step {
			top--
		}
		length, gain := float64(top-start)*step, alt[top]-alt[start]
		if length >= climbMinM && gain >= climbMinGainM && gain >= climbMinGrade*length {
			out = append(out, r.climb(rt, d0+float64(start)*step, d0+float64(top)*step, gain))
		}
		i = next
	}
	return out
}

// profile is the altitude every step metres of ride distance, as ridden (ownHeights) and smoothed
// over climbSmoothM.
func (r *ride) profile(step float64) (alt, smooth []float64) {
	d0 := r.D[0]
	k := int((r.D[r.n-1]-d0)/step) + 1
	alt = make([]float64, k)
	j := 0
	for i := range k {
		x := d0 + float64(i)*step
		for j < r.n-2 && r.D[j+1] < x {
			j++
		}
		a, b := r.D[j], r.D[min(j+1, r.n-1)]
		f := 0.0
		if b > a {
			f = min(1, max(0, (x-a)/(b-a)))
		}
		alt[i] = r.ridden[j] + f*(r.ridden[min(j+1, r.n-1)]-r.ridden[j])
	}
	half := int(math.Round(climbSmoothM / step / 2))
	pre := make([]float64, k+1)
	for i, x := range alt {
		pre[i+1] = pre[i] + x
	}
	smooth = make([]float64, k)
	for i := range k {
		lo, hi := max(0, i-half), min(k, i+half+1)
		smooth[i] = (pre[hi] - pre[lo]) / float64(hi-lo)
	}
	return alt, smooth
}

func (r *ride) climb(rt []float64, from, to, gain float64) Climb {
	length := to - from
	grade := gain / length * 100
	c := Climb{StartD: round(from-r.D[0], 1), EndD: round(to-r.D[0], 1), LengthM: round(length, 1),
		GainM: round(gain, 1), AvgGrade: round(grade, 2), Category: category(length * grade)}
	t := r.timeAt(rt, to) - r.timeAt(rt, from)
	c.TimeS = round(t, 1)
	if t > 0 {
		vam := gain / t * 3600
		c.VAM = round(vam, 0)
		c.FerrariWKg = round(vam/(200+10*grade), 2)
	}
	if r.phys {
		var sum float64
		var n int
		after := func(x float64) int { return sort.Search(r.n, func(i int) bool { return r.D[i] > x }) }
		for i := after(from); i < after(to); i++ {
			if !math.IsNaN(r.power[i]) && r.moving(i) {
				sum += r.power[i]
				n++
			}
		}
		if n > 0 {
			c.AvgPower = round(sum/float64(n), 0)
			c.WKg = round(sum/float64(n)/r.Meta.WeightKg, 2)
		}
	}
	return c
}

// category is Strava's climb category from length (m) × average grade (%), as the game's own
// climb list has it (src/shared/climbs.ts).
func category(score float64) string {
	switch {
	case score >= 80000:
		return "HC"
	case score >= 64000:
		return "1"
	case score >= 32000:
		return "2"
	case score >= 16000:
		return "3"
	case score >= 8000:
		return "4"
	}
	return ""
}

// ridingTime is the seconds ridden up to each sample, pauses left out.
func (r *ride) ridingTime() []float64 {
	rt := make([]float64, r.n)
	for i := 1; i < r.n; i++ {
		rt[i] = rt[i-1] + r.dt[i]
	}
	return rt
}

// movingTime is the seconds moving up to each sample: a stop that wasn't paused is in no climb's
// time, as it is in no average.
func (r *ride) movingTime() []float64 {
	rt := make([]float64, r.n)
	for i := 1; i < r.n; i++ {
		rt[i] = rt[i-1]
		if r.moving(i) {
			rt[i] += r.dt[i]
		}
	}
	return rt
}

// timeAt is the riding time at which the ride first reached distance x, between samples in a
// straight line.
func (r *ride) timeAt(rt []float64, x float64) float64 {
	i := sort.SearchFloat64s(r.D, x)
	switch {
	case i == 0:
		return rt[0]
	case i == r.n:
		return rt[r.n-1]
	}
	f := (x - r.D[i-1]) / (r.D[i] - r.D[i-1])
	return rt[i-1] + f*(rt[i]-rt[i-1])
}
