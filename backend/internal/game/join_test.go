package game

import (
	"encoding/json"
	"testing"
)

type nopConn struct{}

func (nopConn) Send([]byte) {}

// Joining a private room's group starts just behind its rider: on a loop, a step back over the
// line is the lap before (not a lap ahead); on a point-to-point route there are no laps to carry.
func TestJoiningTheGroupKeepsTheRightLap(t *testing.T) {
	g := make([]float64, 256)
	for _, tc := range []struct {
		closed  bool
		s       float64
		lap     int
		wantLap int
	}{{true, 2, 3, 2}, {true, 500, 3, 3}, {false, 1999, 1, 0}} {
		room := NewRoom(Env{Length: 2000, Closed: tc.closed, Grades: g, Headwinds: g}, nil, false)
		room.private = true
		leader, err := room.Join(nopConn{}, JoinInfo{ID: "ana", Name: "Ana"})
		if err != nil {
			t.Fatal(err)
		}
		leader.S, leader.Lap = tc.s, tc.lap
		joiner, err := room.Join(nopConn{}, JoinInfo{ID: "ben", Name: "Ben"})
		if err != nil {
			t.Fatal(err)
		}
		if joiner.Lap != tc.wantLap {
			t.Errorf("closed %v, leader at %v m on lap %d: joiner on lap %d, want %d", tc.closed, tc.s, tc.lap, joiner.Lap, tc.wantLap)
		}
	}
}

// Asked to ride with a friend (?near=), a newcomer starts on their wheel in a public room too; a
// hello with its own place (a reconnect, a continued ride) keeps that place.
func TestJoiningAFriendStartsOnTheirWheel(t *testing.T) {
	g := make([]float64, 256)
	room := NewRoom(Env{Length: 2000, Closed: true, Grades: g, Headwinds: g}, nil, false)
	friend, err := room.Join(nopConn{}, JoinInfo{ID: "ana", Name: "Ana", UserID: "u_ana"})
	if err != nil {
		t.Fatal(err)
	}
	friend.S = 700
	ben, err := room.Join(nopConn{}, JoinInfo{ID: "ben", Name: "Ben", Near: "u_ana"})
	if err != nil {
		t.Fatal(err)
	}
	if ben.S != 700-joinBehindM {
		t.Errorf("near a friend at 700 m: at %v m", ben.S)
	}
	at := 120.0
	cy, err := room.Join(nopConn{}, JoinInfo{ID: "cy", Name: "Cy", Near: "u_ana", At: &At{S: &at}})
	if err != nil {
		t.Fatal(err)
	}
	if cy.S != 120 {
		t.Errorf("own place 120 m, near a friend: at %v m", cy.S)
	}
	dee, err := room.Join(nopConn{}, JoinInfo{ID: "dee", Name: "Dee"})
	if err != nil {
		t.Fatal(err)
	}
	if dee.S != 0 {
		t.Errorf("a public room without a friend: at %v m, not the line", dee.S)
	}
}

// Keep together pulls the riders riding: one paused (brakes full on), gone quiet or finished on a
// point-to-point route is out of the group, neither towed along nor holding the others back.
func TestAPausedRiderIsOutOfTheGroup(t *testing.T) {
	g := make([]float64, 256)
	clock := int64(1_750_000_000_000)
	room := NewRoom(Env{Length: 2000, Closed: true, Grades: g, Headwinds: g}, func() int64 { return clock }, false)
	room.private, room.together = true, true
	var xs []*Rider
	for i, id := range []string{"ana", "ben", "cy"} {
		x, err := room.Join(nopConn{}, JoinInfo{ID: id, Name: id})
		if err != nil {
			t.Fatal(err)
		}
		x.S, x.V, x.Brake, x.InputAt, x.Power = float64(500-20*i), 8, 0, clock, 200
		xs = append(xs, x)
	}
	room.computeTows()
	if xs[0].Tow >= 0 || xs[2].Tow <= 0 {
		t.Fatalf("all riding: tows %v %v %v", xs[0].Tow, xs[1].Tow, xs[2].Tow)
	}
	// Cy pauses 200 m back: Ana and Ben, 20 m apart, are held together about their own middle (7 m
	// past the free 3 m each: 28 N), not pulled back to Cy; Cy isn't towed.
	xs[2].S, xs[2].V, xs[2].Brake = 300, 0, 1
	room.computeTows()
	if xs[2].Tow != 0 || xs[0].Tow != -28 || xs[1].Tow != 28 {
		t.Fatalf("Cy paused: tows %v %v %v", xs[0].Tow, xs[1].Tow, xs[2].Tow)
	}
	// Cy's input stopped coming, Ben's too: the group is Ana alone, so nobody is towed.
	xs[2].Brake = 0
	clock += staleInputMs + 1
	xs[0].InputAt = clock
	room.computeTows()
	if xs[0].Tow != 0 || xs[1].Tow != 0 || xs[2].Tow != 0 {
		t.Fatalf("one riding: tows %v %v %v", xs[0].Tow, xs[1].Tow, xs[2].Tow)
	}
	// A point-to-point route: Ana home at its end is out; Ben and Cy ride on together.
	line := NewRoom(Env{Length: 2000, Closed: false, Grades: g, Headwinds: g}, func() int64 { return clock }, false)
	line.private, line.together = true, true
	var ys []*Rider
	for i, id := range []string{"ana", "ben", "cy"} {
		y, _ := line.Join(nopConn{}, JoinInfo{ID: id, Name: id})
		y.S, y.V, y.Brake, y.InputAt, y.Power = []float64{2000, 1000, 980}[i], 8, 0, clock, 200
		ys = append(ys, y)
	}
	line.computeTows()
	if ys[0].Tow != 0 || ys[1].Tow != -28 || ys[2].Tow != 28 {
		t.Fatalf("Ana home: tows %v %v %v", ys[0].Tow, ys[1].Tow, ys[2].Tow)
	}
}

// A group workout's length counts each step's duration as written, as the TypeScript room reads it:
// a number out of a float's range elsewhere in the step (JavaScript's Infinity) doesn't drop it.
// Only a private room keeps the seats that rode in it (a guest's way back in); a public one, which
// may never empty, keeps none.
func TestGroupWorkoutLengthAndSeats(t *testing.T) {
	g := make([]float64, 256)
	room := NewRoom(Env{Length: 2000, Closed: true, Grades: g, Headwinds: g}, nil, false)
	room.private = true
	x, _ := room.Join(nopConn{}, JoinInfo{ID: "ana", Name: "Ana", Seat: "seat-of-ana-0123456789"})
	room.groupMessage(x, inbound{Action: "start", Workout: json.RawMessage(`{"name":"w","steps":[{"duration":2,"from":1e400},{"duration":"5"},{"duration":30,"to":0.5},7,null]}`)})
	if room.group == nil || room.groupLengthS != 32 {
		t.Fatalf("group %v, length %v s, want 32", room.group != nil, room.groupLengthS)
	}
	if !room.seatsSeen["seat-of-ana-0123456789"] {
		t.Fatal("a private room forgot a seat that rode in it")
	}
	open := NewRoom(Env{Length: 2000, Closed: true, Grades: g, Headwinds: g}, nil, false)
	open.Join(nopConn{}, JoinInfo{ID: "ben", Name: "Ben", Seat: "seat-of-ben-0123456789"})
	if len(open.seatsSeen) != 0 {
		t.Fatalf("a public room kept seats: %v", open.seatsSeen)
	}
}

// The runner's load goes to the log as a warning past 80 % of its people, or once a tick took over
// half its 50 ms: well before riders see the room stutter.
func TestLoadStrained(t *testing.T) {
	for _, c := range []struct {
		l    Load
		want bool
	}{
		{Load{People: 700, MaxPeople: 1000, WorstTickMs: 8}, false},
		{Load{People: 800, MaxPeople: 1000, WorstTickMs: 8}, true},
		{Load{People: 50, MaxPeople: 1000, WorstTickMs: 26}, true},
		{Load{People: 5000, WorstTickMs: 3}, false}, // no cap set
	} {
		if got := loadStrained(c.l); got != c.want {
			t.Errorf("%+v: strained %v, want %v", c.l, got, c.want)
		}
	}
}
