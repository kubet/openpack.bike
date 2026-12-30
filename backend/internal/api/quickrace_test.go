package api

import (
	"strings"
	"testing"
	"time"

	"openpack/backend/internal/plans"
)

// Quick races: for riders with an account (a guest is told to sign in); riders asking for the same
// route and length share its room while there's time to load in, then the next asks get a new one;
// the room's tickets carry its race, the pack racing too; one's own route and odd lengths are refused.
func TestQuickRaces(t *testing.T) {
	e := newEnv(t, plans.Free)
	if st := e.rider().do("POST", "/api/v1/races/quick", map[string]any{"map": "dune_rollers", "distance": 3000}, nil); st != 401 {
		t.Fatalf("a guest's quick race = %d", st)
	}
	ana, ben := e.rider(), e.rider()
	ana.signIn("ana@example.com", "Ana")
	ben.signIn("ben@example.com", "Ben")
	type quick struct {
		Room    string
		StartAt int64
	}
	var a, b, c quick
	if st := ana.do("POST", "/api/v1/races/quick", map[string]any{"map": "dune_rollers", "distance": 3000}, &a); st != 200 || !strings.HasPrefix(a.Room, QuickRoomPrefix) || !ticketRoom.MatchString(a.Room) {
		t.Fatalf("a signed-in rider's quick race = %d %+v", st, a)
	}
	if lead := a.StartAt - time.Now().UnixMilli(); lead < 35_000 || lead > 41_000 {
		t.Fatalf("starts in %d ms", lead)
	}
	ben.do("POST", "/api/v1/races/quick", map[string]any{"map": "dune_rollers", "distance": 3000.2}, &b)
	ana.do("POST", "/api/v1/races/quick", map[string]any{"map": "dune_rollers", "distance": 5000}, &c)
	if b != a || c.Room == a.Room {
		t.Fatalf("shared %+v, other length %+v, first %+v", b, c, a)
	}
	var got struct{ Ticket string }
	ben.do("GET", "/api/v1/rooms/ticket?map=dune_rollers&room="+a.Room, nil, &got)
	tk, err := e.keyed.ParseTicket(got.Ticket, time.Now())
	if err != nil || tk.Event == nil || tk.Event.Kind != "race" || tk.Event.Distance != 3000 || !tk.Event.Bots || tk.Event.StartAt != a.StartAt {
		t.Fatalf("the room's ticket %+v %v", tk, err)
	}
	// Another route's ticket for the code: no race.
	ben.do("GET", "/api/v1/rooms/ticket?map=desert_oval&room="+a.Room, nil, &got)
	if tk, _ := e.keyed.ParseTicket(got.Ticket, time.Now()); tk.Event != nil {
		t.Fatalf("another route's ticket has the race: %+v", tk.Event)
	}
	// A time trial over the same route and length: a room of its own, its tickets saying so.
	var tt quick
	ben.do("POST", "/api/v1/races/quick", map[string]any{"map": "dune_rollers", "distance": 3000, "tt": true}, &tt)
	ben.do("GET", "/api/v1/rooms/ticket?map=dune_rollers&room="+tt.Room, nil, &got)
	if tk, _ := e.keyed.ParseTicket(got.Ticket, time.Now()); tt.Room == a.Room || tk.Event == nil || !tk.Event.TT || tk.Event.Distance != 3000 {
		t.Fatalf("time trial %+v, bunch %+v", tt, a)
	}
	ben.do("GET", "/api/v1/rooms/ticket?map=dune_rollers&room="+a.Room, nil, &got)
	if tk, _ := e.keyed.ParseTicket(got.Ticket, time.Now()); tk.Event == nil || tk.Event.TT {
		t.Fatalf("the bunch race's ticket says time trial: %+v", tk.Event)
	}
	if st := ana.do("POST", "/api/v1/races/quick", map[string]any{"map": "route_0123456789abcdef0123456789abcdef", "distance": 3000}, nil); st != 400 {
		t.Fatalf("one's own route = %d", st)
	}
	if st := ana.do("POST", "/api/v1/races/quick", map[string]any{"map": "dune_rollers", "distance": 50}, nil); st != 400 {
		t.Fatalf("a 50 m race = %d", st)
	}
}

// Too little left to load in: the next rider gets a new room; the first stays known to tickets.
func TestAQuickRaceRoomIsHandedOutWhileThereIsTime(t *testing.T) {
	var q quickRaces
	now := time.Unix(1_800_000_000, 0)
	first := q.take("dune_rollers", 3000, false, now)
	if again := q.take("dune_rollers", 3000, false, now.Add(quickLead-quickJoinBy)); again != first {
		t.Fatal("not shared with time to load in")
	}
	next := q.take("dune_rollers", 3000, false, now.Add(quickLead-quickJoinBy+time.Second))
	if next == first || q.event(first.room, "dune_rollers") == nil {
		t.Fatal("handed out too late, or the first forgotten")
	}
	q.take("dune_rollers", 5000, false, now.Add(quickKeep+2*quickLead))
	if q.event(first.room, "dune_rollers") != nil || len(q.open) != 1 {
		t.Fatalf("old rooms kept: %d open", len(q.open))
	}
}
