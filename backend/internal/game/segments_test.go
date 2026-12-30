package game

import (
	"fmt"
	"math"
	"testing"
)

// A signed-in rider on a trainer times a segment: the effort goes to the boards (a verified
// trainer time); a guest's doesn't, nor one ridden kept together (the group's pull is in it).
func TestSegmentEffortsGoToTheBoardsWhenTheyCount(t *testing.T) {
	flat := make([]float64, 256)
	for _, tc := range []struct {
		name, user string
		together   bool
		offAt      float64 // together switched off here (0: never)
		want       int
	}{{"signed in", "u-ana", false, 0, 1}, {"a guest", "", false, 0, 0}, {"kept together", "u-ana", true, 0, 0},
		// Towed most of the way, together switched off 5 m before the end: the pull is in the time.
		{"together off just before the end", "u-ana", true, 395, 0}} {
		// Kept together with Ben, who rides far weaker: Ana is held back (towed).
		ben := tc.together
		clock := int64(1_750_000_000_000)
		room := NewRoom(Env{Map: "flat", Length: 2000, Closed: true, Grades: flat, Headwinds: flat, Segments: []EnvSegment{{ID: "sprint", StartS: 100, EndS: 400}}}, func() int64 { return clock }, false)
		room.together = tc.together
		var got []SegmentEffort
		room.Efforts = func(e SegmentEffort) { got = append(got, e) }
		start, lap := 90.0, 0.0
		x, err := room.Join(nopConn{}, JoinInfo{ID: "ana", Name: "Ana", UserID: tc.user, At: &At{S: &start, Lap: &lap}})
		if err != nil {
			t.Fatal(err)
		}
		if ben {
			room.Join(nopConn{}, JoinInfo{ID: "ben", Name: "Ben", UserID: "u-ben", At: &At{S: &start, Lap: &lap}})
		}
		for i := 0; i < 1600 && x.S < 420; i++ {
			if tc.offAt > 0 && x.S >= tc.offAt {
				room.together = false
			}
			room.Handle("ana", []byte(fmt.Sprintf(`{"t":"input","pedal":0,"brake":0,"seq":%d,"trainer":{"power":%d,"cadence":90}}`, i, 280+i%7)))
			if ben {
				room.Handle("ben", []byte(fmt.Sprintf(`{"t":"input","pedal":0,"brake":0,"seq":%d,"trainer":{"power":110,"cadence":80}}`, i)))
			}
			room.simulate()
			clock += 1000 / TickRate
		}
		if len(got) != tc.want {
			t.Fatalf("%s: %d efforts, want %d", tc.name, len(got), tc.want)
		}
		if tc.want == 1 {
			cat, counts := got[0].Board()
			if got[0].Segment != "sprint" || got[0].Map != "flat" || got[0].UserID != "u-ana" || cat != "trainer" || !counts || got[0].Ms < 15000 || got[0].Ms > 60000 {
				t.Fatalf("%s: %+v (%s %v)", tc.name, got[0], cat, counts)
			}
		}
	}
}

// A climb's top and the descent after it overlap on most generated maps (the climb runs on past the
// summit, the descent starts before it): both are timed, each from its own start to its own end.
func TestOverlappingSegmentsAreEachTimed(t *testing.T) {
	flat := make([]float64, 256)
	clock := int64(1_750_000_000_000)
	room := NewRoom(Env{Map: "flat", Length: 2000, Closed: true, Grades: flat, Headwinds: flat,
		Segments: []EnvSegment{{ID: "kom", StartS: 100, EndS: 400}, {ID: "descent", StartS: 380, EndS: 700}}}, func() int64 { return clock }, false)
	var got []SegmentEffort
	room.Efforts = func(e SegmentEffort) { got = append(got, e) }
	start, lap := 90.0, 0.0
	x, err := room.Join(nopConn{}, JoinInfo{ID: "ana", Name: "Ana", UserID: "u-ana", At: &At{S: &start, Lap: &lap}})
	if err != nil {
		t.Fatal(err)
	}
	for i := 0; i < 4000 && x.S < 720; i++ {
		room.Handle("ana", []byte(fmt.Sprintf(`{"t":"input","pedal":0,"brake":0,"seq":%d,"trainer":{"power":%d,"cadence":90}}`, i, 280+i%7)))
		room.simulate()
		clock += 1000 / TickRate
	}
	if len(got) != 2 || got[0].Segment != "kom" || got[1].Segment != "descent" {
		t.Fatalf("efforts = %+v, want kom then descent", got)
	}
	// Each is timed from its own start: the descent's clock started while the climb's still ran.
	if !(got[0].Ms > 5000 && got[1].Ms > 5000 && got[0].At <= got[1].At) {
		t.Fatalf("kom %.0f ms at %d, descent %.0f ms at %d", got[0].Ms, got[0].At, got[1].Ms, got[1].At)
	}
	if len(x.segments) != 0 {
		t.Fatalf("still on %d segments past them all", len(x.segments))
	}
}

// An effort's power is its measured seconds' mean (none on the keyboard); its draft share the
// ticks ridden in a draft.
func TestEffortPower(t *testing.T) {
	p := func(v float64) *float64 { return &v }
	e := &raceRunner{samples: []EffortSample{{P: p(300)}, {P: p(310)}, {}}, ticks: 40, draftTicks: 10}
	avg, draft := effortPower(e)
	if avg == nil || *avg != 305 || draft == nil || *draft != 25 {
		t.Fatalf("%v %v", avg, draft)
	}
	e.Cat = "kb"
	if avg, _ := effortPower(e); avg != nil {
		t.Fatal("keyboard watts as measured power")
	}
}

// Moved by the server mid-segment (a race's grid, a development jump) past its end: not a time.
func TestAMoveOverASegmentsEndIsNoTime(t *testing.T) {
	flat := make([]float64, 256)
	clock := int64(1_750_000_000_000)
	room := NewRoom(Env{Map: "flat", Length: 2000, Closed: true, Grades: flat, Headwinds: flat, Segments: []EnvSegment{{ID: "sprint", StartS: 100, EndS: 1100}}}, func() int64 { return clock }, false)
	room.DevTools = true
	var got []SegmentEffort
	room.Efforts = func(e SegmentEffort) { got = append(got, e) }
	start, lap := 90.0, 0.0
	x, err := room.Join(nopConn{}, JoinInfo{ID: "ana", Name: "Ana", UserID: "u-ana", At: &At{S: &start, Lap: &lap}})
	if err != nil {
		t.Fatal(err)
	}
	ride := func(until float64) {
		for i := 0; i < 4000 && x.S < until; i++ {
			room.Handle("ana", []byte(fmt.Sprintf(`{"t":"input","pedal":0,"brake":0,"seq":%d,"trainer":{"power":%d,"cadence":90}}`, i, 280+i%7)))
			room.simulate()
			clock += 1000 / TickRate
		}
	}
	ride(300)
	room.Handle("ana", []byte(`{"t":"teleport","s":1103}`))
	ride(1200)
	if len(got) != 0 {
		t.Fatalf("a jump over the end was timed: %+v", got)
	}
}

// segmentRide: Ana rides the flat sprint (100 m to 400 m) from 90 m on a trainer at about 280 W,
// her weight and the week's (RaceKg) as given, kept together or not; the room's segment message to
// her, the efforts it posted that a board keeps, and her station each tick.
func segmentRide(t *testing.T, kg, raceKg float64, together bool) (map[string]any, []SegmentEffort, []float64) {
	return segmentRideWith(t, kg, raceKg, together, false)
}

// segmentRideWith: segmentRide with Ben beside her at the start, riding far weaker (110 W).
func segmentRideWith(t *testing.T, kg, raceKg float64, together, ben bool) (map[string]any, []SegmentEffort, []float64) {
	t.Helper()
	flat := make([]float64, 256)
	clock := int64(1_750_000_000_000)
	room := NewRoom(Env{Map: "flat", Length: 2000, Closed: true, Grades: flat, Headwinds: flat, Segments: []EnvSegment{{ID: "sprint", StartS: 100, EndS: 400}}}, func() int64 { return clock }, false)
	room.together = together
	var got []SegmentEffort
	room.Efforts = func(e SegmentEffort) {
		if _, counts := e.Board(); counts {
			got = append(got, e)
		}
	}
	start, lap, conn := 90.0, 0.0, &recorder{}
	x, err := room.Join(conn, JoinInfo{ID: "ana", Name: "Ana", UserID: "u-ana", WeightKg: &kg, RaceKg: raceKg, At: &At{S: &start, Lap: &lap}})
	if err != nil {
		t.Fatal(err)
	}
	if ben {
		room.Join(nopConn{}, JoinInfo{ID: "ben", Name: "Ben", UserID: "u-ben", At: &At{S: &start, Lap: &lap}})
	}
	stations := []float64{x.S}
	for i := 0; i < 1600 && x.S < 420; i++ {
		room.Handle("ana", []byte(fmt.Sprintf(`{"t":"input","pedal":0,"brake":0,"seq":%d,"trainer":{"power":%d,"cadence":90}}`, i, 280+i%7)))
		if ben {
			room.Handle("ben", []byte(fmt.Sprintf(`{"t":"input","pedal":0,"brake":0,"seq":%d,"trainer":{"power":110,"cadence":80}}`, i)))
		}
		room.simulate()
		clock += 1000 / TickRate
		stations = append(stations, x.S)
	}
	for _, m := range conn.got {
		if msg, ok := m.(map[string]any); ok && msg["t"] == "segment" {
			return msg, got, stations
		}
	}
	t.Fatal("no segment message")
	return nil, nil, nil
}

// A board counts a rider at their week's weight, as a race does: stated 58 kg on an 80 kg account,
// a climb went 21 % faster, verified, onto the board and the climber's jersey.
func TestASegmentRiddenLighterThanTheWeeksWeightIsOnNoBoard(t *testing.T) {
	// Verified (the rider's own record), marked lighter: on no board.
	msg, posted, _ := segmentRide(t, 58, 80, false)
	if msg["verdict"] != "verified" || msg["lighter"] != true || len(posted) != 0 {
		t.Fatalf("58 kg on an 80 kg week: %v, %d posted", msg, len(posted))
	}
	for _, kg := range []float64{79.2, 80, 84} {
		if msg, posted, _ := segmentRide(t, kg, 80, false); msg["verdict"] != "verified" || msg["lighter"] != nil || len(posted) != 1 {
			t.Fatalf("%.1f kg on an 80 kg week: %v, %d posted", kg, msg, len(posted))
		}
	}
}

// Timed at its lines, each crossed within its tick, as a race's finish: whole ticks put riders 30 ms
// apart out of order and tied the same tick's (the board then went by which write landed first).
func TestASegmentIsTimedAtItsLines(t *testing.T) {
	msg, _, s := segmentRide(t, 75, 0, false)
	cross := func(line float64) float64 {
		for i := 1; i < len(s); i++ {
			if s[i-1] < line && s[i] >= line {
				return (float64(i-1) + (line-s[i-1])/(s[i]-s[i-1])) / TickRate
			}
		}
		t.Fatalf("never crossed %.0f m", line)
		return 0
	}
	want := (cross(400) - cross(100)) * 1000
	if ms := msg["ms"].(float64); math.Abs(ms-want) > 2 {
		t.Fatalf("timed %.1f ms, crossed its lines %.1f ms apart", ms, want)
	}
}

// Kept together, the message says so: the rider's own records go by it too (no record from a tow).
func TestATowedSegmentSaysSo(t *testing.T) {
	if msg, posted, _ := segmentRideWith(t, 75, 0, true, true); msg["towed"] != true || len(posted) != 0 {
		t.Fatalf("kept together with Ben: %v, %d posted", msg, len(posted))
	}
	// Alone in a kept-together room (or Ben there, the room not keeping together): nothing pulls.
	for _, c := range [][2]bool{{true, false}, {false, true}} {
		if msg, posted, _ := segmentRideWith(t, 75, 0, c[0], c[1]); msg["towed"] != nil || len(posted) != 1 {
			t.Fatalf("together %v, Ben %v: %v, %d posted", c[0], c[1], msg, len(posted))
		}
	}
}

// In a race the room holds the rider at their week's weight: a segment ridden in it isn't lighter
// (it was flagged so, and lost its board, jersey and record).
func TestASegmentRiddenInARaceAtTheWeeksWeightIsntLighter(t *testing.T) {
	flat := make([]float64, 256)
	clock := int64(1_750_000_000_000)
	room := NewRoom(Env{Map: "flat", Length: 2000, Closed: true, Grades: flat, Headwinds: flat, Segments: []EnvSegment{{ID: "sprint", StartS: 300, EndS: 500}}}, func() int64 { return clock }, false)
	start, lap, kg, conn := 90.0, 0.0, 75.0, &recorder{}
	x, err := room.Join(conn, JoinInfo{ID: "ana", Name: "Ana", UserID: "u-ana", WeightKg: &kg, RaceKg: 80, At: &At{S: &start, Lap: &lap}})
	if err != nil {
		t.Fatal(err)
	}
	input := func(i int) {
		room.Handle("ana", []byte(fmt.Sprintf(`{"t":"input","pedal":0,"brake":0,"seq":%d,"trainer":{"power":%d,"cadence":90}}`, i, 280+i%7)))
	}
	input(0)
	room.Handle("ana", []byte(`{"t":"race","action":"start","distance":1000}`))
	for i := 1; i < 4000 && x.S < 520; i++ {
		input(i)
		room.simulate()
		clock += 1000 / TickRate
	}
	for _, m := range conn.got {
		if msg, ok := m.(map[string]any); ok && msg["t"] == "segment" {
			if msg["verdict"] != "verified" || msg["lighter"] != nil {
				t.Fatalf("in the race at 80 kg: %v", msg)
			}
			return
		}
	}
	t.Fatalf("no segment timed in the race (race %+v)", room.race)
}
