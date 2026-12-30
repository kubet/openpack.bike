package coach

import (
	"math"
	"testing"
)

// road is `km` of a steady grade (fraction) into a headwind (m/s), in 100 m steps.
func road(grade, wind, km float64) *Ahead {
	a := &Ahead{StepM: 100}
	for range int(km * 10) {
		a.Grades = append(a.Grades, grade*1000)
		a.Winds = append(a.Winds, wind*10)
	}
	return a
}

func freeRide(a *Ahead, intent string) Context {
	c := flat
	c.Ahead, c.Intent = a, intent
	return c
}

// On the flat, a steady ride's band is 60-75 % of CP: plainly under it (the 30 s mean 5 % under)
// for a while, HARDER; back in it, HOLD; plainly over it (still under CP), EASIER. The first word
// is HOLD, and each stands at least 15 s.
func TestStateOnTheFlat(t *testing.T) {
	s, ctx := NewSession(&legs), freeRide(road(0, 0, 3), "")
	s.Add(secs(30, 120, 88, 130, 8))
	if st := s.State(ctx); st == nil || st.Kind != "hold" || st.Lo != 150 || st.Hi != 188 || st.Intent != "steady" || st.Why != "steady on the flat" {
		t.Fatalf("first %+v", st)
	}
	s.Add(secs(16, 120, 88, 130, 8))
	if st := s.State(ctx); st.Kind != "harder" {
		t.Fatalf("under the band %+v", st)
	}
	s.Add(secs(15, 170, 88, 130, 9))
	if st := s.State(ctx); st.Kind != "hold" {
		t.Fatalf("back in it %+v", st)
	}
	// A few watts over the band's top (a rider's wobble) isn't EASIER; plainly over it is.
	s.Add(secs(40, 195, 88, 130, 10))
	if st := s.State(ctx); st.Kind != "hold" {
		t.Fatalf("a few watts over %+v", st)
	}
	s.Add(secs(40, 230, 88, 130, 10))
	if st := s.State(ctx); st.Kind != "easier" {
		t.Fatalf("over it %+v", st)
	}
}

// A word stays at least dwellS: under the band again 5 s after HOLD came, still HOLD.
func TestStateDwells(t *testing.T) {
	s, ctx := NewSession(&legs), freeRide(road(0, 0, 3), "")
	s.Add(secs(30, 170, 88, 130, 9))
	s.State(ctx)
	s.Add(secs(31, 120, 88, 130, 8))
	if st := s.State(ctx); st.Kind != "harder" {
		t.Fatalf("under %+v", st)
	}
	// Back over the band at once (a jump): HARDER stays its 15 s all the same.
	s.Add(secs(5, 400, 88, 130, 9))
	if st := s.State(ctx); st.Kind != "harder" {
		t.Fatalf("left after 5 s: %+v", st)
	}
	s.Add(secs(11, 170, 88, 130, 9))
	if st := s.State(ctx); st.Kind != "hold" {
		t.Fatalf("after the dwell %+v", st)
	}
}

// Up a 6 % climb the band rises 6 % (the rider's own CP), to the intent's ceiling at most; a
// headwind counts as climbing; a rise momentum carries over is ridden as the flat.
func TestStateClimbAndWind(t *testing.T) {
	s := NewSession(&legs)
	s.Add(secs(30, 170, 88, 130, 4))
	climb := s.State(freeRide(road(.06, 0, 2), ""))
	if climb.Lo != 159 || climb.Hi != 199 || climb.Why != "6 % for 2.0 km" {
		t.Fatalf("climb %+v", climb)
	}
	steep := s.State(freeRide(road(.15, 0, 2), ""))
	if steep.Hi != 205 || math.Abs(steep.Lo-165) > .5 {
		t.Fatalf("steep climb: +10 %% at most, the ceiling 82 %% of CP: %+v", steep)
	}
	s2 := NewSession(&legs)
	s2.Add(secs(30, 170, 88, 130, 9))
	wind := s2.State(freeRide(road(0, 5, 2), ""))
	if wind.Lo <= 150 || wind.Lo > 165 {
		t.Fatalf("headwind %+v", wind)
	}
	bump := &Ahead{StepM: 100, Grades: []float64{15, 15, 0, 0, 0, 0}, Winds: make([]float64, 6)}
	if st := s2.State(freeRide(bump, "")); st.Lo != 150 || st.Hi != 188 {
		t.Fatalf("a bump momentum carries %+v", st)
	}
}

// A descent is for recovering, said at once (no dwell); back on the road's work, HOLD.
func TestStateDescentRecovers(t *testing.T) {
	s := NewSession(&legs)
	s.Add(secs(30, 170, 88, 130, 9))
	s.State(freeRide(road(0, 0, 3), ""))
	s.Add(secs(2, 60, 88, 130, 14))
	if st := s.State(freeRide(road(-.05, 0, 2), "")); st.Kind != "recover" || st.Why != "downhill: let it run" {
		t.Fatalf("descent %+v", st)
	}
	// Easing off the descent to −2.5 %: still recovering (it leaves over −2 %), and at least 10 s.
	s.Add(secs(5, 60, 88, 130, 13))
	if st := s.State(freeRide(road(-.025, 0, 2), "")); st.Kind != "recover" {
		t.Fatalf("−2.5 %% %+v", st)
	}
	s.Add(secs(15, 170, 88, 130, 9))
	if st := s.State(freeRide(road(0, 0, 3), "")); st.Kind != "hold" {
		t.Fatalf("after %+v", st)
	}
}

// A steady ride doesn't spend W′: over CP until it dips, EASIER, saying why.
func TestStateSteadyKeepsUnderCP(t *testing.T) {
	s, ctx := NewSession(&legs), freeRide(road(0, 0, 3), "")
	s.Add(secs(30, 170, 88, 130, 9))
	s.State(ctx)
	s.Add(secs(16, 360, 95, 150, 11))
	if st := s.State(ctx); st.Kind != "easier" || st.Why != "over your CP: keep it steady" {
		t.Fatalf("over CP %+v", st)
	}
}

// The intent sets the band: hard 80-90 % of CP; auto on a deeply tired day is easy.
func TestStateIntent(t *testing.T) {
	s := NewSession(&legs)
	s.Add(secs(30, 210, 88, 130, 10))
	if st := s.State(freeRide(road(0, 0, 3), "hard")); st.Lo != 200 || st.Hi != 225 || st.Intent != "hard" {
		t.Fatalf("hard %+v", st)
	}
	tired := legs
	tired.Form = &Form{Fitness: 60, Fatigue: 95, Form: -35}
	s2 := NewSession(&tired)
	s2.Add(secs(30, 120, 88, 130, 8))
	if st := s2.State(freeRide(road(0, 0, 3), "auto")); st.Intent != "easy" || st.Lo != 113 || st.Hi != 155 {
		t.Fatalf("tired %+v", st)
	}
}

// Spin: under 60 rpm for 15 s at the band's work.
func TestStateSpin(t *testing.T) {
	s, ctx := NewSession(&legs), freeRide(road(.05, 0, 2), "")
	s.Add(secs(30, 180, 52, 140, 4))
	if st := s.State(ctx); !st.Spin {
		t.Fatalf("grinding %+v", st)
	}
	s.Add(secs(6, 180, 85, 140, 4))
	if st := s.State(ctx); st.Spin {
		t.Fatalf("spinning again %+v", st)
	}
}

// No word without legs to read or a road ahead, on the keyboard, or in ERG; an FTP alone gives the
// bands from it.
func TestStateOff(t *testing.T) {
	keys := NewSession(&legs)
	keys.Add(secs(30, -1, 0, 0, 8))
	if st := keys.State(freeRide(road(0, 0, 3), "")); st != nil {
		t.Fatalf("keyboard %+v", st)
	}
	s := NewSession(&legs)
	s.Add(secs(30, 170, 88, 130, 9))
	if st := s.State(flat); st != nil {
		t.Fatalf("no road ahead %+v", st)
	}
	erg := freeRide(road(0, 0, 3), "")
	erg.Control = "erg"
	if st := s.State(erg); st != nil {
		t.Fatalf("ERG %+v", st)
	}
	if st := NewSession(nil).State(freeRide(road(0, 0, 3), "")); st != nil {
		t.Fatalf("no legs %+v", st)
	}
	ftp := FTPRider(200)
	f := NewSession(&ftp)
	f.Add(secs(30, 140, 88, 130, 9))
	if st := f.State(freeRide(road(0, 0, 3), "")); st == nil || st.Lo != 120 || st.Hi != 150 {
		t.Fatalf("FTP %+v", st)
	}
}

// With the state shown, the climb's pacing words (push, ease, go) give way to it.
func TestStatesCarryThePacing(t *testing.T) {
	s, ctx := NewSession(&legs), ctxOn(3000, .06)
	s.Add(secs(120, 200, 85, 140, 4))
	if c := s.Next(ctx); c == nil || c.Kind != "push" {
		t.Fatalf("without states: %+v", c)
	}
	s2 := NewSession(&legs)
	ctx.Ahead = road(.06, 0, 3)
	s2.Add(secs(120, 200, 85, 140, 4))
	if c := s2.Next(ctx); c != nil && (c.Kind == "push" || c.Kind == "ease" || c.Kind == "go") {
		t.Fatalf("with states: %+v", c)
	}
}

// An hour on rolling roads (2 km at 4 %, 1 km down at 3 %, 3 km flat, over and over) by a rider who
// follows the word: in the band with a power meter's ±5 % wobble, harder or easier when told. The
// word changes with the road, not with the wobble: a few times a lap, never back and forth.
func TestStatesDontFlicker(t *testing.T) {
	// The road with a few per mille of noise (a mapped road's), the descent at −3 % ± 0.5 %, and a
	// 2 m/s wind turning with the loop (head on the climb, behind down the descent).
	bump := func(x float64) float64 { return .003 * math.Sin(x/37) }
	gradeAt := func(x float64) float64 {
		switch m := math.Mod(x, 6000); {
		case m < 2000:
			return .04 + bump(x)
		case m < 3000:
			return -.03 + .005*math.Sin(x/90)
		}
		return bump(x)
	}
	windAt := func(x float64) float64 { return 2 * math.Cos(math.Mod(x, 6000)/6000*2*math.Pi) }
	ahead := func(x float64) *Ahead {
		a := &Ahead{StepM: 100}
		for i := range 30 {
			at := x + float64(i)*100 + 50
			a.Grades = append(a.Grades, math.Round(gradeAt(at)*1000))
			a.Winds = append(a.Winds, math.Round(windAt(at)*10))
		}
		return a
	}
	s, x, seed := NewSession(&legs), 0.0, uint32(7)
	noise := func() float64 { seed = seed*1664525 + 1013904223; return float64(seed>>8)/float64(1<<24)*.1 - .05 }
	kinds, changes, last, laps := map[string]int{}, 0, "", 0.0
	target := 170.0
	for range 3600 / 5 {
		var batch []Second
		for range 5 {
			p := target * (1 + noise())
			v := steadySpeed(p, gradeAt(x), 83, .32)
			x += v
			batch = append(batch, Second{P: &p, C: 88, HR: 135, V: v})
		}
		s.Add(batch)
		ctx := freeRide(ahead(x), "")
		st := s.State(ctx)
		if st == nil && s.Seconds() >= 10 {
			t.Fatal("no state")
		} else if st == nil {
			continue
		}
		kinds[st.Kind]++
		if st.Kind != last {
			changes++
			last = st.Kind
		}
		// The rider follows: the band's middle, or nothing on the way down.
		target = (st.Lo + st.Hi) / 2
		if st.Kind == "recover" {
			target = 60
		}
	}
	laps = x / 6000
	t.Logf("%d changes over %.1f laps, %v (5 s calls)", changes, laps, kinds)
	if perLap := float64(changes) / laps; perLap > 4 || kinds["recover"] == 0 || kinds["hold"] < kinds["harder"]+kinds["easier"] {
		t.Fatalf("%d changes over %.1f laps (%.1f a lap), %v", changes, laps, perLap, kinds)
	}
}

// Coasting where the road isn't a descent (a gentle downhill, a tailwind): HARDER, not HOLD.
func TestStateCoastingIsntHold(t *testing.T) {
	s, ctx := NewSession(&legs), freeRide(road(-.015, 0, 3), "")
	s.Add(secs(30, 0, 0, 110, 9))
	s.State(ctx)
	s.Add(secs(16, 0, 0, 110, 9))
	if st := s.State(ctx); st.Kind != "harder" {
		t.Fatalf("coasting on −1.5 %%: %+v", st)
	}
}

// After a sprint (W′ down a fifth) and back under CP: not EASIER while W′ comes back.
func TestStateAfterASprint(t *testing.T) {
	s, ctx := NewSession(&legs), freeRide(road(0, 0, 3), "")
	s.Add(secs(30, 170, 88, 130, 9))
	s.State(ctx)
	s.Add(secs(10, 700, 110, 160, 12))
	s.Add(secs(15, 170, 88, 140, 9))
	if st := s.State(ctx); st.Kind == "easier" {
		t.Fatalf("easier under CP: %+v (W′ %.0f)", st, s.wbal)
	}
}

// Why: the road's own grade, the wind apart; a climb that begins further into the window counts.
func TestStateWhy(t *testing.T) {
	s := NewSession(&legs)
	s.Add(secs(30, 170, 88, 130, 4))
	if st := s.State(freeRide(road(0, 8, 2), "")); st.Why != "into the wind" {
		t.Fatalf("headwind %+v", st)
	}
	if st := s.State(freeRide(road(.03, 8, 2), "")); st.Why != "3 % for 2.0 km" {
		t.Fatalf("windy climb %+v", st)
	}
	later := road(.06, 0, 2)
	later.Grades[0] = 0
	if st := s.State(freeRide(later, "")); st.Why != "6 % for 1.9 km" {
		t.Fatalf("a climb a step on %+v", st)
	}
}

// Smart or auto gears hold the cadence: no spin hint.
func TestStateNoSpinInGears(t *testing.T) {
	s, ctx := NewSession(&legs), freeRide(road(.05, 0, 2), "")
	ctx.Control = "gears"
	s.Add(secs(30, 180, 52, 140, 4))
	if st := s.State(ctx); st.Spin {
		t.Fatalf("gears %+v", st)
	}
}
