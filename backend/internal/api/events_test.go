package api

import (
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"openpack/backend/internal/plans"
	"openpack/backend/internal/store"
)

// Scheduling a ride: a signed-in rider schedules a race (not too soon, a real distance), anyone
// sees it, others say they're in and out, a rider has at most five ahead, only its creator cancels it.
func TestScheduledRides(t *testing.T) {
	e := newEnv(t, plans.Free)
	ana, ben, guest := e.rider(), e.rider(), e.rider()
	ana.signIn("ana@example.com", "Ana")
	ben.signIn("ben@example.com", "Ben")
	at := func(d time.Duration) int64 { return time.Now().Add(d).UnixMilli() }

	if st := guest.do("POST", "/api/v1/events", map[string]any{"map": "dune_rollers", "kind": "race", "distance": 10000, "startAt": at(time.Hour)}, nil); st != 401 {
		t.Fatalf("a guest scheduling = %d, want 401", st)
	}
	if st := ana.do("POST", "/api/v1/events", map[string]any{"map": "dune_rollers", "kind": "race", "distance": 10000, "startAt": at(time.Minute)}, nil); st != 400 {
		t.Fatalf("a start a minute away = %d, want 400", st)
	}
	if st := ana.do("POST", "/api/v1/events", map[string]any{"map": "dune_rollers", "kind": "race", "distance": 50, "startAt": at(time.Hour)}, nil); st != 400 {
		t.Fatalf("a 50 m race = %d, want 400", st)
	}
	if st := ana.do("POST", "/api/v1/events", map[string]any{"map": "route_0123456789abcdef0123456789abcdef", "kind": "group", "startAt": at(time.Hour)}, nil); st != 400 {
		t.Fatalf("an event on one's own route = %d, want 400", st)
	}
	var race store.Event
	if st := ana.do("POST", "/api/v1/events", map[string]any{"map": "dune_rollers", "kind": "race", "distance": 10000, "startAt": at(time.Hour)}, &race); st != 201 || race.Riders != 1 || !race.In || race.CreatorName != "Ana" || len(race.Room) != 10 {
		t.Fatalf("schedule = %d %+v", st, race)
	}
	var list struct{ Events []store.Event }
	guest.do("GET", "/api/v1/events?kind=race", nil, &list)
	if len(list.Events) != 1 || list.Events[0].ID != race.ID || list.Events[0].In {
		t.Fatalf("a guest's list %+v", list.Events)
	}
	guest.do("GET", "/api/v1/events?kind=group", nil, &list)
	if len(list.Events) != 0 {
		t.Fatalf("group rides %+v", list.Events)
	}
	var got store.Event
	if st := ben.do("PUT", "/api/v1/events/"+race.ID+"/riders/me", nil, &got); st != 200 || got.Riders != 2 || !got.In {
		t.Fatalf("Ben in = %d %+v", st, got)
	}
	var out store.Event
	if st := ben.do("DELETE", "/api/v1/events/"+race.ID+"/riders/me", nil, &out); st != 200 || out.Riders != 1 || out.In {
		t.Fatalf("Ben out = %d %+v", st, out)
	}
	for i := 0; i < 4; i++ {
		if st := ana.do("POST", "/api/v1/events", map[string]any{"map": "dune_rollers", "kind": "group", "together": true, "startAt": at(time.Duration(i+2) * time.Hour)}, nil); st != 201 {
			t.Fatalf("schedule %d = %d", i+2, st)
		}
	}
	if st := ana.do("POST", "/api/v1/events", map[string]any{"map": "dune_rollers", "kind": "group", "startAt": at(9 * time.Hour)}, nil); st != 409 {
		t.Fatalf("a sixth = %d, want 409", st)
	}
	if st := ben.do("DELETE", "/api/v1/events/"+race.ID, nil, nil); st != 404 {
		t.Fatalf("Ben cancelling Ana's = %d, want 404", st)
	}
	if st := ana.do("DELETE", "/api/v1/events/"+race.ID, nil, nil); st != 204 {
		t.Fatalf("Ana cancelling = %d, want 204", st)
	}
	if st := guest.do("GET", "/api/v1/events/"+race.ID, nil, nil); st != 404 {
		t.Fatalf("a cancelled ride = %d, want 404", st)
	}
	if ev, err := e.store.EventByRoom(t.Context(), race.Room); err == nil {
		t.Fatalf("the cancelled ride's room still has it: %+v", ev)
	}
}

// Requests at once can't each pass the count: thirty in parallel make five events.
func TestEventCapHoldsUnderParallelRequests(t *testing.T) {
	e := newEnv(t, plans.Free)
	cy := e.rider()
	cy.signIn("cy@example.com", "Cy")
	var wg sync.WaitGroup
	var made atomic.Int32
	for i := range 30 {
		wg.Add(1)
		go func() {
			defer wg.Done()
			if st := cy.do("POST", "/api/v1/events", map[string]any{"map": "dune_rollers", "kind": "group", "startAt": time.Now().Add(time.Duration(i+2) * time.Hour).UnixMilli()}, nil); st == 201 {
				made.Add(1)
			}
		}()
	}
	wg.Wait()
	if made.Load() != eventsPerRider {
		t.Fatalf("%d events made in parallel, want %d", made.Load(), eventsPerRider)
	}
}

// Scheduled rides and quick races are on the routes whose list offers them: a race on a group
// ride's long day, or a ride on a map no list has, is turned away.
func TestRidesAreOnTheRoutesThatOfferThem(t *testing.T) {
	e := newEnv(t, plans.Free)
	ana := e.rider()
	ana.signIn("ana@example.com", "Ana")
	start := time.Now().Add(time.Hour).UnixMilli()
	for _, c := range []struct {
		path string
		body map[string]any
		want int
	}{
		{"/api/v1/events", map[string]any{"map": "tour_of_the_peaks", "kind": "race", "distance": 10000, "startAt": start}, 400},
		{"/api/v1/events", map[string]any{"map": "alpine_loop", "kind": "group", "startAt": start}, 400},
		{"/api/v1/events", map[string]any{"map": "harbour_crit", "kind": "group", "startAt": start}, 400},
		{"/api/v1/events", map[string]any{"map": "tour_of_the_peaks", "kind": "group", "startAt": start}, 201},
		{"/api/v1/races/quick", map[string]any{"map": "tour_of_the_peaks", "distance": 3000}, 400},
		{"/api/v1/races/quick", map[string]any{"map": "harbour_crit", "distance": 3000}, 200},
	} {
		if st := ana.do("POST", c.path, c.body, nil); st != c.want {
			t.Fatalf("%s %v = %d, want %d", c.path, c.body, st, c.want)
		}
	}
}
