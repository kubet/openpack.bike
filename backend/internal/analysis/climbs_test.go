package analysis

import (
	"math"
	"math/rand/v2"
	"testing"
)

// climbRide rides 1 km flat, 2 km at 6 % (at 4 m/s), 1 km flat, 400 m at 4 % (at 6 m/s) and 1 km
// flat, at 280 W throughout. Distance is along the road, so a grade g lifts sin(atan g) a metre.
func climbRide() Stream {
	type section struct{ length, grade, speed float64 }
	sections := []section{{1000, 0, 10}, {2000, 0.06, 4}, {1000, 0, 10}, {400, 0.04, 6}, {1000, 0, 10}}
	at := func(d float64) (alt, grade, speed float64) {
		alt, start := 100.0, 0.0
		for _, s := range sections {
			alt += math.Min(math.Max(d-start, 0), s.length) * s.grade / math.Sqrt(1+s.grade*s.grade)
			if d >= start && d < start+s.length {
				grade, speed = s.grade, s.speed
			}
			start += s.length
		}
		if speed == 0 {
			speed = 10
		}
		return alt, grade, speed
	}
	var p []float64
	var ds []float64
	for d := 0.0; d < 5400; {
		ds = append(ds, d)
		p = append(p, 280)
		for range 100 {
			_, _, v := at(d)
			d += v / 100
		}
	}
	s := powered(p)
	for i, d := range ds {
		s.D[i] = d
		s.Alt[i], s.Grade[i], s.V[i] = at(d)
	}
	return s
}

func TestClimbsOnASyntheticProfile(t *testing.T) {
	a := Analyze(climbRide(), Options{})
	sin := func(g float64) float64 { return g / math.Sqrt(1+g*g) }
	want := []struct {
		start, end, gain, timeS float64
		category                string
	}{
		{1000, 3000, 2000 * sin(0.06), 500, "4"},
		{4000, 4400, 400 * sin(0.04), 400.0 / 6, ""},
	}
	if len(a.Climbs) != len(want) {
		t.Fatalf("%d climbs, want %d: %+v", len(a.Climbs), len(want), a.Climbs)
	}
	for i, w := range want {
		c := a.Climbs[i]
		vam := w.gain / w.timeS * 3600
		t.Logf("climb %d: %+v (true gain %.1f m, VAM %.0f m/h)", i, c, w.gain, vam)
		if !near(c.StartD, w.start, 10) || !near(c.EndD, w.end, 10) || !near(c.LengthM, w.end-w.start, 10) {
			t.Errorf("climb %d spans %v–%v m, want %v–%v", i, c.StartD, c.EndD, w.start, w.end)
		}
		if !near(c.GainM, w.gain, 0.2) || !near(c.AvgGrade, w.gain/(w.end-w.start)*100, 0.05) {
			t.Errorf("climb %d gains %v m at %v %%, want %.1f m", i, c.GainM, c.AvgGrade, w.gain)
		}
		if c.Category != w.category {
			t.Errorf("climb %d category %q, want %q", i, c.Category, w.category)
		}
		if !near(c.VAM, vam, 0.01*vam) || !near(c.TimeS, w.timeS, 1) {
			t.Errorf("climb %d VAM %v m/h in %v s, want %.0f in %.0f", i, c.VAM, c.TimeS, vam, w.timeS)
		}
		if c.AvgPower != 280 || c.WKg != 3.73 || !near(c.FerrariWKg, c.VAM/(200+10*c.AvgGrade), 0.01) {
			t.Errorf("climb %d power %v W, %v W/kg, Ferrari %v", i, c.AvgPower, c.WKg, c.FerrariWKg)
		}
	}
}

// A stop on a climb that wasn't paused (braked to rest, 0 W, the seconds still recorded) is in neither
// its time nor its power, as the ride's summary has none of it: 2 km at 6 % at 280 W, two minutes
// stopped halfway up, still 500 s, VAM 862 and 280 W.
func TestAStopOnAClimbIsNotRidden(t *testing.T) {
	base := climbRide()
	at := 0
	for base.D[at] < 2000 {
		at++
	}
	const stop = 120
	n := len(base.T)
	s := newStream(n + stop)
	for j := range n + stop {
		i := j
		if j >= at+stop {
			i = j - stop
		} else if j > at {
			i = at
		}
		for k, c := range s.columns() {
			(*c.col)[j] = (*base.columns()[k].col)[i]
		}
		s.T[j] = float64(j) * 1000
		if j > at && j < at+stop {
			s.V[j], s.P[j], s.SP[j] = 0, 0, 0
		}
	}
	c := Analyze(s, Options{}).Climbs[0]
	if !near(c.TimeS, 500, 1) || !near(c.VAM, 862, 9) || c.AvgPower != 280 {
		t.Errorf("a climb with a stop: %v s, VAM %v, %v W; want 500 s, 862, 280 W", c.TimeS, c.VAM, c.AvgPower)
	}
}

func TestClimbCategories(t *testing.T) {
	cases := []struct {
		lengthM, gradePct float64
		want              string
	}{
		{2000, 6, "4"}, {1000, 5, ""}, {5000, 4, "3"}, {8000, 5, "2"}, {10000, 7, "1"}, {15000, 8, "HC"}, {1600, 5, "4"}, {1599, 5, ""},
	}
	for _, c := range cases {
		if got := category(c.lengthM * c.gradePct); got != c.want {
			t.Errorf("%v m at %v %%: %q, want %q", c.lengthM, c.gradePct, got, c.want)
		}
	}
}

// A race's grid moves the rider without riding there: up 300 m onto a rim road at the gun. The
// summary counts no distance and no climb for the move, and Ride Lab neither: its climbing, its
// energy and its climbs are the road ridden (it said 330 m climbed, the summary 7). Crossing a
// loop's line is no jump.
func TestAJumpIsNoClimb(t *testing.T) {
	s := newStream(240)
	for i := range 240 {
		s.S[i] = math.Mod(3800+8*float64(i), 4000) // over the line at the 25th second
		if i >= 120 {
			s.S[i] = math.Mod(1500+8*float64(i-120), 4000) // the grid: 1.7 km on, 300 m up
			s.Alt[i] = 400 + 0.4*float64(i-120)            // then 5 % up for two minutes: 47.6 m
		}
		s.Grade[i] = 0
		if i >= 120 {
			s.Grade[i] = 0.05
		}
	}
	a := Analyze(s, Options{})
	if !near(a.Summary.ClimbM, 47.6, 0.5) {
		t.Fatalf("climbed %.1f m, the road gives 47.6", a.Summary.ClimbM)
	}
	if up := 83 * 9.80665 * 47.6 / 1000; !near(a.Energy.GravityUp, up, 0.5) {
		t.Fatalf("climbing stored %.1f kJ, the road gives %.1f", a.Energy.GravityUp, up)
	}
	for _, c := range a.Climbs {
		if c.GainM > 60 {
			t.Fatalf("a climb of %.0f m from the jump: %+v", c.GainM, c)
		}
	}
	// A stream without stations keeps every step.
	s.S = make(Column, 240)
	if a := Analyze(s, Options{}); a.Summary.ClimbM < 300 {
		t.Fatalf("without stations: climbed %.1f m", a.Summary.ClimbM)
	}
}

// The summary's climb is the ride page's: every rise of the road as ridden. A real-terrain road
// rises and dips from one second's sample to the next, and a 3-sample median clipped each such top
// (Ride Lab said 3,263 m of Brandon where the ride's page said 3,387).
func TestTheClimbIsTheRidePages(t *testing.T) {
	// Rolling hills with the terrain's bumps on them (a fixed draw), the road straight between knots
	// 8 m apart, heights to the decimetre as the client records them; ridden at 8 m/s, a knot a second.
	const n, v = 3600, 8.0
	rng := rand.New(rand.NewPCG(1, 2))
	s := newStream(n)
	for i := range n {
		s.Alt[i] = math.Round((100+30*math.Sin(float64(i)*v/400)+0.4*rng.Float64())*10) / 10
	}
	// The page's climb: rideEngine's rise(grade, distDelta) each tenth of a second.
	page := 0.0
	for i := 1; i < n; i++ {
		up := s.Alt[i] - s.Alt[i-1]
		g := up / math.Sqrt(v*v-up*up)
		s.Grade[i] = g
		for range 10 {
			page += max(0, v/10*g/math.Hypot(1, g))
		}
	}
	if a := Analyze(s, Options{}); !near(a.Summary.ClimbM, page, 1) {
		t.Fatalf("Ride Lab climbed %.1f m, the ride's page %.1f", a.Summary.ClimbM, page)
	}
}
