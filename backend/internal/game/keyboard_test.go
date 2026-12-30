package game

import (
	"fmt"
	"math"
	"testing"
)

// Keyboard riding is play (the owner, 2026-10-04): no keyboard watts in a race or on a board, no
// basic trainer's estimate in a race, no route badge for a rider the group carried.

func flatRoom(clock *int64, length float64, segs []EnvSegment) *Room {
	flat := make([]float64, 256)
	return NewRoom(Env{Map: "flat", Length: length, Closed: true, Grades: flat, Headwinds: flat, Segments: segs}, func() int64 { return *clock }, false)
}

// onTrainer: power from a trainer (est: a basic trainer's wheel-speed estimate) with cadence;
// onKeys: the keyboard, full pedal, Shift held.
func onTrainer(i, w int, est bool) []byte {
	e := ""
	if est {
		e = `,"est":1`
	}
	return []byte(fmt.Sprintf(`{"t":"input","pedal":0,"brake":0,"seq":%d,"trainer":{"power":%d,"cadence":%d%s}}`, i, w+i%7, 88+i%5, e))
}

func onKeys(i int) []byte {
	return []byte(fmt.Sprintf(`{"t":"input","pedal":1,"brake":0,"seq":%d,"attack":1}`, i))
}

func kg(v float64) *float64 { return &v }

func TestABasicTrainersEstimateIsOutAtTheGun(t *testing.T) {
	clock := int64(1_750_000_000_000)
	room := flatRoom(&clock, 4000, nil)
	start, lap := 100.0, 0.0
	room.Join(nopConn{}, JoinInfo{ID: "ana", Name: "Ana", UserID: "u-ana", At: &At{S: &start, Lap: &lap}})
	room.Handle("ana", onTrainer(0, 200, true))
	room.Handle("ana", []byte(`{"t":"race","action":"start","distance":500}`))
	if room.race == nil || room.race.phase != "countdown" {
		t.Fatalf("no countdown: %+v", room.race)
	}
	for i := 0; i < 20*20 && room.race != nil; i++ {
		room.Handle("ana", onTrainer(i, 200, true))
		room.simulate()
		clock += 1000 / TickRate
	}
	if room.race != nil {
		t.Fatalf("the estimate raced: phase %s, %d entrants", room.race.phase, len(room.race.entrants))
	}
}

// A racer on a trainer whose last metres go on the keyboard with Shift (inside the switch grace):
// they roll through them, no faster than on the trainer, and the time stands.
func TestARacerOnTheKeyboardRolls(t *testing.T) {
	finish := map[bool]int64{}
	for _, keys := range []bool{false, true} {
		clock := int64(1_750_000_000_000)
		room := flatRoom(&clock, 4000, nil)
		start, lap := 100.0, 0.0
		x, _ := room.Join(nopConn{}, JoinInfo{ID: "ana", Name: "Ana", UserID: "u-ana", WeightKg: kg(95), At: &At{S: &start, Lap: &lap}})
		room.Handle("ana", onTrainer(0, 150, false))
		room.Handle("ana", []byte(`{"t":"race","action":"start","distance":500}`))
		kbTicks := 0
		for i := 0; i < 20*300 && room.race.phase != "done"; i++ {
			e := room.race.entrants[0]
			if keys && room.race.phase == "racing" && x.S-e.Origin+e.Offset > 440 && kbTicks < 5*TickRate-2 {
				room.Handle("ana", onKeys(i))
				kbTicks++
				room.simulate()
				if x.Power != 0 {
					t.Fatalf("keyboard watts in the race: %.0f W", x.Power)
				}
			} else {
				room.Handle("ana", onTrainer(i, 150, false))
				room.simulate()
			}
			clock += 1000 / TickRate
		}
		e := room.race.entrants[0]
		if e.FinishMs == nil || e.Verdict != "verified" {
			t.Fatalf("keys %v: finish %v, verdict %q %q", keys, e.FinishMs, e.Verdict, e.Flag)
		}
		finish[keys] = *e.FinishMs
	}
	if finish[true] < finish[false] {
		t.Fatalf("the keyboard's metres were faster: %d ms against %d on the trainer", finish[true], finish[false])
	}
}

// A segment ridden on a trainer, its last stretch on the keyboard with Shift: not on the boards
// (a segment has no switch grace); the same on the trainer throughout is.
func TestKeyboardSecondsKeepASegmentOffTheBoards(t *testing.T) {
	for _, kbAt := range []float64{1e9, 300} {
		clock := int64(1_750_000_000_000)
		room := flatRoom(&clock, 4000, []EnvSegment{{ID: "sprint", StartS: 100, EndS: 400}})
		var got []SegmentEffort
		room.Efforts = func(e SegmentEffort) { got = append(got, e) }
		start, lap := 90.0, 0.0
		x, _ := room.Join(nopConn{}, JoinInfo{ID: "ana", Name: "Ana", UserID: "u-ana", WeightKg: kg(95), At: &At{S: &start, Lap: &lap}})
		kbTicks := 0
		for i := 0; i < 4000 && x.S < 420; i++ {
			if x.S >= kbAt && kbTicks < 5*TickRate-2 {
				room.Handle("ana", onKeys(i))
				kbTicks++
			} else {
				room.Handle("ana", onTrainer(i, 150, false))
			}
			room.simulate()
			clock += 1000 / TickRate
		}
		if len(got) != 1 {
			t.Fatalf("keyboard from %v m: %d efforts", kbAt, len(got))
		}
		_, counts := got[0].Board()
		if want := kbAt > 1e8; counts != want || (got[0].Verdict == "verified") != want {
			t.Fatalf("keyboard from %v m: verdict %s, on the board %v", kbAt, got[0].Verdict, counts)
		}
	}
}

// Kept together, a rider whose trainer sends 0 W (dropped out) is carried round by the group: their
// metres aren't theirs, no route badge.
func TestARiderTheGroupCarriesEarnsNoRouteBadge(t *testing.T) {
	clock := int64(1_750_000_000_000)
	flat := make([]float64, 256)
	room := NewRoom(Env{Map: "flat", Length: 2000, Closed: true, Grades: flat, Headwinds: flat, Catalog: &EnvCatalog{}}, func() int64 { return clock }, false)
	room.together = true
	var got []string
	room.Routes = func(d RouteDone) { got = append(got, d.UserID) }
	s0, s1, lap := 10.0, 12.0, 0.0
	room.Join(nopConn{}, JoinInfo{ID: "ana", Name: "Ana", UserID: "u-ana", At: &At{S: &s1, Lap: &lap}})
	ben, _ := room.Join(nopConn{}, JoinInfo{ID: "ben", Name: "Ben", UserID: "u-ben", At: &At{S: &s0, Lap: &lap}})
	for i := 0; i < 20*600 && ben.Lap < 2; i++ {
		room.Handle("ana", onTrainer(i, 250, false))
		room.Handle("ben", []byte(fmt.Sprintf(`{"t":"input","pedal":0,"brake":0,"seq":%d,"trainer":{"power":0}}`, i)))
		room.simulate()
		clock += 1000 / TickRate
	}
	if ben.Lap < 2 {
		t.Fatalf("Ben wasn't carried round: lap %d", ben.Lap)
	}
	for _, id := range got {
		if id == "u-ben" {
			t.Fatalf("route badge for the carried rider (measured %.0f m)", ben.measuredM)
		}
	}
}

// Kept together, the back of the group riding on its own legs (helped along by the group's pull,
// not carried) earns the route's badge as the front does.
func TestTheGroupsBackEarnsTheRouteBadge(t *testing.T) {
	clock := int64(1_750_000_000_000)
	flat := make([]float64, 256)
	room := NewRoom(Env{Map: "flat", Length: 2000, Closed: true, Grades: flat, Headwinds: flat, Catalog: &EnvCatalog{}}, func() int64 { return clock }, false)
	room.together = true
	got := map[string]bool{}
	room.Routes = func(d RouteDone) { got[d.UserID] = true }
	s0, s1, lap := 10.0, 12.0, 0.0
	room.Join(nopConn{}, JoinInfo{ID: "ana", Name: "Ana", UserID: "u-ana", At: &At{S: &s1, Lap: &lap}})
	ben, _ := room.Join(nopConn{}, JoinInfo{ID: "ben", Name: "Ben", UserID: "u-ben", At: &At{S: &s0, Lap: &lap}})
	towed := 0
	for i := 0; i < 20*600 && ben.Lap < 2; i++ {
		room.Handle("ana", onTrainer(i, 300, false))
		room.Handle("ben", onTrainer(i, 170, false))
		room.simulate()
		if ben.Tow > 0 {
			towed++
		}
		clock += 1000 / TickRate
	}
	if ben.Lap < 2 || towed < 20*60 {
		t.Fatalf("Ben wasn't kept with the group: lap %d, towed %d ticks", ben.Lap, towed)
	}
	if !got["u-ana"] || !got["u-ben"] {
		t.Fatalf("badges %v (Ben measured %.0f m)", got, ben.measuredM)
	}
}

// Kept together on a rolling road, the back of the group pedalling the whole lap earns the route's
// badge as the front does: into each climb the road takes more than their legs push, and the speed
// they carry pays the rest, not the group (Lighthouse Hills, 150 W/80 kg with 240 W/70 kg: no badge).
func TestTheGroupsBackEarnsTheRouteBadgeOverClimbs(t *testing.T) {
	clock := int64(1_750_000_000_000)
	grades, flat := make([]float64, 256), make([]float64, 256)
	for i := range grades {
		switch k := i % 64; {
		case k >= 24 && k < 44:
			grades[i] = .07
		case k >= 44:
			grades[i] = -.07
		}
	}
	room := NewRoom(Env{Map: "rolling", Length: 6000, Closed: true, Grades: grades, Headwinds: flat, Catalog: &EnvCatalog{}}, func() int64 { return clock }, false)
	room.together = true
	got := map[string]bool{}
	room.Routes = func(d RouteDone) { got[d.UserID] = true }
	s0, s1, lap, anaKg, benKg := 10.0, 12.0, 0.0, 70.0, 80.0
	room.Join(nopConn{}, JoinInfo{ID: "ana", Name: "Ana", UserID: "u-ana", WeightKg: &anaKg, At: &At{S: &s1, Lap: &lap}})
	ben, _ := room.Join(nopConn{}, JoinInfo{ID: "ben", Name: "Ben", UserID: "u-ben", WeightKg: &benKg, At: &At{S: &s0, Lap: &lap}})
	towed, lapM := 0, 0.0
	for i := 0; i < 20*3600 && ben.Lap < 2; i++ {
		room.Handle("ana", onTrainer(i, 240, false))
		room.Handle("ben", onTrainer(i, 150, false))
		lapM = ben.measuredM - ben.measuredAt
		room.simulate()
		if ben.Tow > 0 {
			towed++
		}
		clock += 1000 / TickRate
	}
	if ben.Lap < 2 || towed < 20*60 {
		t.Fatalf("Ben wasn't kept with the group: lap %d, towed %d ticks", ben.Lap, towed)
	}
	if !got["u-ana"] || !got["u-ben"] {
		t.Fatalf("badges %v (Ben measured %.0f m of the lap)", got, lapM)
	}
}

// Kept together, a rider back from a pause is pulled up to the group harder than their legs push:
// helped back, not carried, their metres count (as the pull alone judged, a 20 s pause on a 3 km
// loop cost the badge: 2,717 m of the 2,750 needed).
func TestARiderBackFromAPauseInTheGroupEarnsTheRouteBadge(t *testing.T) {
	clock := int64(1_750_000_000_000)
	flat := make([]float64, 256)
	room := NewRoom(Env{Map: "flat", Length: 3000, Closed: true, Grades: flat, Headwinds: flat, Catalog: &EnvCatalog{}}, func() int64 { return clock }, false)
	room.together = true
	got := map[string]bool{}
	room.Routes = func(d RouteDone) { got[d.UserID] = true }
	s0, s1, lap := 10.0, 12.0, 0.0
	room.Join(nopConn{}, JoinInfo{ID: "ana", Name: "Ana", UserID: "u-ana", At: &At{S: &s1, Lap: &lap}})
	ben, _ := room.Join(nopConn{}, JoinInfo{ID: "ben", Name: "Ben", UserID: "u-ben", At: &At{S: &s0, Lap: &lap}})
	lapM, paused := 0.0, -1
	for i := 0; i < 20*1200 && ben.Lap < 2; i++ {
		room.Handle("ana", onTrainer(i, 250, false))
		if ben.Lap == 1 && paused < 0 {
			// The lap with the pause is judged on its own: not the badge the first lap earned.
			delete(got, "u-ben")
		}
		if ben.Lap == 1 && ben.S > 500 && paused < 0 {
			paused = i
		}
		if paused >= 0 && i < paused+20*20 {
			room.Handle("ben", []byte(fmt.Sprintf(`{"t":"input","pedal":0,"brake":1,"seq":%d,"trainer":{"power":0,"cadence":0}}`, i)))
		} else {
			room.Handle("ben", onTrainer(i, 250, false))
		}
		lapM = ben.measuredM - ben.measuredAt
		room.simulate()
		clock += 1000 / TickRate
	}
	if ben.Lap < 2 || paused < 0 {
		t.Fatalf("Ben didn't ride the lap with a pause: lap %d, paused at tick %d", ben.Lap, paused)
	}
	if !got["u-ben"] {
		t.Fatalf("badges %v (Ben measured %.0f m of the lap)", got, lapM)
	}
}

// Kept together, a rider barely turning the pedals (40 W behind 300 W) is carried, not helped
// along: no route badge (1 W while towed earned it in a mutant the other tests let pass).
func TestARiderBarelyPedallingInTheGroupEarnsNoRouteBadge(t *testing.T) {
	clock := int64(1_750_000_000_000)
	flat := make([]float64, 256)
	room := NewRoom(Env{Map: "flat", Length: 2000, Closed: true, Grades: flat, Headwinds: flat, Catalog: &EnvCatalog{}}, func() int64 { return clock }, false)
	room.together = true
	got := map[string]bool{}
	room.Routes = func(d RouteDone) { got[d.UserID] = true }
	s0, s1, lap := 10.0, 12.0, 0.0
	room.Join(nopConn{}, JoinInfo{ID: "ana", Name: "Ana", UserID: "u-ana", At: &At{S: &s1, Lap: &lap}})
	ben, _ := room.Join(nopConn{}, JoinInfo{ID: "ben", Name: "Ben", UserID: "u-ben", At: &At{S: &s0, Lap: &lap}})
	for i := 0; i < 20*900 && ben.Lap < 2; i++ {
		room.Handle("ana", onTrainer(i, 300, false))
		room.Handle("ben", onTrainer(i, 40, false))
		room.simulate()
		clock += 1000 / TickRate
	}
	if ben.Lap < 2 {
		t.Fatalf("Ben wasn't carried round: lap %d", ben.Lap)
	}
	if !got["u-ana"] || got["u-ben"] {
		t.Fatalf("badges %v (Ben measured %.0f m)", got, ben.measuredM)
	}
}

// A sprint that starts on the line: the rider who joins there (loading, brakes on, a standing
// start) rides it out untimed; the next lap, ridden into at speed, is timed.
func TestJoiningOnASegmentDoesntTimeIt(t *testing.T) {
	clock := int64(1_750_000_000_000)
	room := flatRoom(&clock, 1000, []EnvSegment{{ID: "line", StartS: 0, EndS: 300}})
	var got []SegmentEffort
	room.Efforts = func(e SegmentEffort) { got = append(got, e) }
	x, _ := room.Join(nopConn{}, JoinInfo{ID: "ana", Name: "Ana", UserID: "u-ana", WeightKg: kg(70)})
	for i := 0; i < 20*3; i++ { // loading the world: no input yet
		room.simulate()
		clock += 1000 / TickRate
	}
	for i := 0; i < 20*600 && x.Lap < 2; i++ {
		room.Handle("ana", onTrainer(i, 250, false))
		room.simulate()
		clock += 1000 / TickRate
		if x.Lap == 0 && len(got) > 0 {
			t.Fatalf("the joining lap was timed: %.0f ms", got[0].Ms)
		}
	}
	if len(got) != 1 {
		t.Fatalf("%d efforts after a flying lap, want 1", len(got))
	}
}

// A rider stopped on a segment and left connected: past segmentMaxS it is ridden out untimed and
// its seconds let go, not kept one a second for as long as they stay.
func TestAParkedRiderLetsTheSegmentGo(t *testing.T) {
	clock := int64(1_750_000_000_000)
	room := flatRoom(&clock, 1000, []EnvSegment{{ID: "s", StartS: 100, EndS: 900}})
	var got []SegmentEffort
	room.Efforts = func(e SegmentEffort) { got = append(got, e) }
	x, _ := room.Join(nopConn{}, JoinInfo{ID: "ana", Name: "Ana", UserID: "u-ana", WeightKg: kg(70)})
	i := 0
	for ; i < 20*120 && x.S < 150; i++ {
		room.Handle("ana", onTrainer(i, 250, false))
		room.simulate()
		clock += 1000 / TickRate
	}
	seg := x.segments["s"]
	if seg == nil || seg.partial || len(seg.runner.samples) == 0 {
		t.Fatalf("on the segment: %+v", seg)
	}
	// Six hours on it, as if parked there.
	seg.startTick -= segmentMaxS * TickRate
	room.Handle("ana", onTrainer(i, 250, false))
	room.simulate()
	if !seg.partial || seg.runner.samples != nil {
		t.Fatalf("after six hours: partial %v, %d samples", seg.partial, len(seg.runner.samples))
	}
	for ; i < 20*600 && x.Lap < 1; i++ {
		room.Handle("ana", onTrainer(i, 250, false))
		room.simulate()
		clock += 1000 / TickRate
	}
	if len(got) != 0 {
		t.Fatalf("timed: %+v", got)
	}
}

// The pack rolls with you: a person who hasn't set off (loading in, the first ride's questions)
// finds it still near when they do, not 250 m up the road; riding, they have it to ride with.
func TestThePackWaitsForAPersonNotRidingYet(t *testing.T) {
	clock := int64(1_750_000_000_000)
	flat := make([]float64, 256)
	room := NewRoom(Env{Map: "flat", Length: 4000, Closed: true, Grades: flat, Headwinds: flat}, func() int64 { return clock }, true)
	x, _ := room.Join(nopConn{}, JoinInfo{ID: "ana", Name: "Ana", Pack: "steady"})
	// The bunch: its riders ahead of the person (one sets off 140 m up the road), how far on average.
	bunch := func() float64 {
		sum, n := 0.0, 0.0
		for _, b := range room.riders {
			if d := routeDelta(b.S, x.S, 4000, true); b.pack != nil && d > 0 {
				sum, n = sum+d, n+1
			}
		}
		return sum / math.Max(1, n)
	}
	start := bunch()
	for i := 0; i < 20*120; i++ { // two minutes reading, no input
		room.simulate()
		clock += 1000 / TickRate
	}
	if moved := bunch() - start; moved > 60 {
		t.Fatalf("the pack rode %.0f m on from a person not riding yet", moved)
	}
	for i := 0; i < 20*60; i++ { // a minute on the keyboard
		room.Handle("ana", onKeys(i))
		room.simulate()
		clock += 1000 / TickRate
	}
	if far := bunch(); far > 150 {
		t.Fatalf("riding, the pack is %.0f m ahead", far)
	}
}

// "Ridden whole" is the whole route but a few hundred metres: joining a friend 1.9 km past the
// line of a 20 km loop earns no badge at the line (a tenth of it was let go); a lap from the line does.
func TestARouteBadgeNeedsTheRouteRiddenWhole(t *testing.T) {
	flat := make([]float64, 256)
	clock := int64(1_750_000_000_000)
	room := NewRoom(Env{Map: "loop", Length: 20000, Closed: true, Grades: flat, Headwinds: flat, Catalog: &EnvCatalog{Climb: 10}}, func() int64 { return clock }, false)
	var got []RouteDone
	room.Routes = func(d RouteDone) { got = append(got, d) }
	s, lap := 1900.0, 0.0
	x, _ := room.Join(nopConn{}, JoinInfo{ID: "ana", Name: "Ana", UserID: "u", At: &At{S: &s, Lap: &lap}})
	for i := 0; i < 400000 && x.Lap < 2; i++ {
		room.Handle("ana", onTrainer(i, 300, false))
		room.simulate()
		clock += 1000 / TickRate
		if x.Lap == 1 && len(got) > 0 {
			t.Fatalf("a badge for 18.1 km of a 20 km loop")
		}
	}
	if len(got) != 1 {
		t.Fatalf("%d badges after a whole lap from the line, want 1", len(got))
	}
}
