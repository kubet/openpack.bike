package api

import (
	"bytes"
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"path/filepath"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"openpack/backend/internal/auth"
	"openpack/backend/internal/game"
	"openpack/backend/internal/mail"
	"openpack/backend/internal/plans"
	"openpack/backend/internal/store"
)

// A ride ticket: a guest's says nothing of them; a signed-in rider's has their account, name and
// weight for races; a scheduled ride's room has its event. Runners alone may post segment times.
func TestRideTickets(t *testing.T) {
	e := newEnv(t, plans.Free)
	guest, ana := e.rider(), e.rider()
	u := ana.signIn("ana@example.com", "Ana")
	var got struct{ Ticket string }
	if st := guest.do("GET", "/api/v1/rooms/ticket?map=dune_rollers", nil, &got); st != 200 {
		t.Fatalf("guest ticket = %d", st)
	}
	tk, err := e.keyed.ParseTicket(got.Ticket, time.Now())
	if err != nil || tk.UserID != "" || tk.Map != "dune_rollers" {
		t.Fatalf("guest ticket %+v %v", tk, err)
	}
	ana.do("PUT", "/api/v1/me/preferences", map[string]any{"preferences": map[string]any{"op:weight": "68"}, "version": 0}, nil)
	var ev store.Event
	ana.do("POST", "/api/v1/events", map[string]any{"map": "dune_rollers", "kind": "race", "distance": 10000, "startAt": time.Now().Add(time.Hour).UnixMilli()}, &ev)
	ana.do("GET", "/api/v1/rooms/ticket?map=dune_rollers&room="+ev.Room, nil, &got)
	tk, err = e.keyed.ParseTicket(got.Ticket, time.Now())
	if err != nil || tk.UserID != u.ID || tk.Name != "Ana" || tk.RaceKg != 68 || tk.Event == nil || tk.Event.Distance != 10000 || tk.Room != ev.Room {
		t.Fatalf("Ana's ticket %+v %v", tk, err)
	}
	if st := guest.do("GET", "/api/v1/rooms/ticket?map=bad%20map", nil, nil); st != 400 {
		t.Fatalf("a bad route = %d", st)
	}
	if st := guest.do("POST", "/internal/v1/efforts", map[string]any{"Map": "dune_rollers"}, nil); st != 403 {
		t.Fatalf("a browser posting a segment time = %d, want 403", st)
	}
}

// A ticket names the account to start next to only when it is the rider's friend: a stranger's,
// a request not yet accepted, or a guest's ask names none.
func TestATicketNamesOnlyAFriendToStartNextTo(t *testing.T) {
	e := newEnv(t, plans.Free)
	guest, ana, ben, cy := e.rider(), e.rider(), e.rider(), e.rider()
	ua, ub := ana.signIn("ana@example.com", "Ana"), ben.signIn("ben@example.com", "Ben")
	cy.signIn("cy@example.com", "Cy")
	near := func(r *rider, id string) string {
		var got struct{ Ticket string }
		if st := r.do("GET", "/api/v1/rooms/ticket?map=dune_rollers&near="+id, nil, &got); st != 200 {
			t.Fatalf("ticket = %d", st)
		}
		tk, err := e.keyed.ParseTicket(got.Ticket, time.Now())
		if err != nil {
			t.Fatal(err)
		}
		return tk.Near
	}
	ben.do("POST", "/api/v1/me/friends", map[string]string{"friendCode": ua.FriendCode}, nil)
	if n := near(ben, ua.ID); n != "" {
		t.Fatalf("asked, not accepted: near %q", n)
	}
	ana.do("POST", "/api/v1/me/friends/"+ub.ID+"/accept", nil, nil)
	if n := near(ben, ua.ID); n != ua.ID {
		t.Fatalf("Ana's friend: near %q", n)
	}
	if n := near(cy, ua.ID); n != "" {
		t.Fatalf("a stranger: near %q", n)
	}
	if n := near(guest, ua.ID); n != "" {
		t.Fatalf("a guest: near %q", n)
	}
	if st := ben.do("GET", "/api/v1/rooms/ticket?map=dune_rollers&near=a%20b", nil, nil); st != 400 {
		t.Fatalf("a bad account = %d", st)
	}
}

// With the runners' key, a runner's segment time goes on the board.
func TestARunnersSegmentTimeIsKept(t *testing.T) {
	db, err := store.Open(context.Background(), filepath.Join(t.TempDir(), "r.db"))
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()
	u, _, _ := db.UserForEmail(context.Background(), "cy@example.com", "Cy")
	s := New(Options{Store: db, Keyed: auth.NewKeyed(bytes.Repeat([]byte{7}, 32)), Mailer: mail.Log{}, Dev: true, Free: plans.Free, RunnerKey: "k3y"})
	// A trainer's verified time goes on the board; one on the keyboard (for play) on none.
	effort, _ := json.Marshal(game.SegmentEffort{Map: "desert_oval", Segment: "back_sprint", UserID: u.ID, Name: "Cy", Ms: 21000, Verdict: "verified", At: time.Now().UnixMilli()})
	keyboard, _ := json.Marshal(game.SegmentEffort{Map: "desert_oval", Segment: "back_sprint", UserID: u.ID, Name: "Cy", Ms: 19000, Cat: "kb", Verdict: "unmeasured", At: time.Now().UnixMilli()})
	post := func(key string, efforts ...[]byte) int {
		body := effort
		if len(efforts) > 0 {
			body = efforts[0]
		}
		req, _ := http.NewRequest("POST", "/internal/v1/efforts", bytes.NewReader(body))
		req.Header.Set("Content-Type", "application/json")
		req.Header.Set(game.RunnerKeyHeader, key)
		rec := httptest.NewRecorder()
		s.Handler().ServeHTTP(rec, req)
		return rec.Code
	}
	if st := post("wrong"); st != 403 {
		t.Fatalf("a wrong key = %d", st)
	}
	if st := post("k3y"); st != 204 {
		t.Fatalf("the runners' key = %d", st)
	}
	if st := post("k3y", keyboard); st != 204 {
		t.Fatalf("a keyboard time = %d", st)
	}
	board, err := db.SegmentBoard(context.Background(), "desert_oval", "back_sprint", "trainer", 0, 10, "", false)
	if err != nil || len(board.Rows) != 1 || board.Rows[0].Name != "Cy" || board.Rows[0].Ms != 21000 {
		t.Fatalf("board %+v %v", board, err)
	}
	if kb, _ := db.SegmentBoard(context.Background(), "desert_oval", "back_sprint", "kb", 0, 10, "", false); len(kb.Rows) != 0 {
		t.Fatalf("a keyboard board %+v", kb)
	}
}

// A route's segment leaders for the jerseys: each segment's fastest on the trainer's board over the
// last day (an older time, a keyboard time and another route's don't lead); runners only.
func TestARunnerAsksForTheSegmentLeaders(t *testing.T) {
	db, err := store.Open(context.Background(), filepath.Join(t.TempDir(), "l.db"))
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()
	ctx, now := context.Background(), time.Now()
	ana, _, _ := db.UserForEmail(ctx, "ana@example.com", "Ana")
	ben, _, _ := db.UserForEmail(ctx, "ben@example.com", "Ben")
	add := func(u store.User, seg, cat string, ms float64, ago time.Duration, mapName string) {
		if err := db.AddSegmentEffort(ctx, u.ID, mapName, seg, cat, ms, now.Add(-ago).UnixMilli(), nil, nil); err != nil {
			t.Fatal(err)
		}
	}
	add(ana, "dash", "trainer", 21000, time.Hour, "desert_oval")
	add(ben, "dash", "trainer", 20000, 30*time.Hour, "desert_oval") // faster, but yesterday's
	add(ben, "dash", "kb", 15000, time.Minute, "desert_oval")       // the keyboard's
	add(ben, "hill", "trainer", 90000, 2*time.Hour, "desert_oval")
	add(ana, "hill", "trainer", 95000, time.Hour, "desert_oval")
	add(ana, "dash", "trainer", 10000, time.Hour, "dune_rollers")
	s := New(Options{Store: db, Keyed: auth.NewKeyed(bytes.Repeat([]byte{7}, 32)), Mailer: mail.Log{}, Dev: true, Free: plans.Free, RunnerKey: "k3y"})
	ask := func(key string) (int, map[string]string) {
		req, _ := http.NewRequest("GET", "/internal/v1/leaders?map=desert_oval", nil)
		req.Header.Set(game.RunnerKeyHeader, key)
		rec := httptest.NewRecorder()
		s.Handler().ServeHTTP(rec, req)
		var out struct{ Leaders map[string]string }
		json.Unmarshal(rec.Body.Bytes(), &out)
		return rec.Code, out.Leaders
	}
	if st, _ := ask("wrong"); st != 403 {
		t.Fatalf("a wrong key = %d", st)
	}
	if st, leaders := ask("k3y"); st != 200 || len(leaders) != 2 || leaders["dash"] != ana.ID || leaders["hill"] != ben.ID {
		t.Fatalf("leaders %d %v", st, leaders)
	}
}

// A route ridden whole (a runner's word, with the runners' key) is the rider's badge, once: its
// XP (the route's kilometres and climbing again) joins their level, and the account lists it.
func TestARouteRiddenWholeJoinsTheAccount(t *testing.T) {
	e := newEnv(t, plans.Free, func(o *Options) { o.RunnerKey = "k3y" })
	ana := e.rider()
	u := ana.signIn("ana@example.com", "Ana")
	post := func(key string) int {
		body, _ := json.Marshal(game.RouteDone{Map: "harbour_crit", UserID: u.ID, LengthM: 3157, ClimbM: 10, At: 1_790_000_000_000})
		req, _ := http.NewRequest("POST", e.srv.URL+"/internal/v1/routes", bytes.NewReader(body))
		req.Header.Set("Content-Type", "application/json")
		req.Header.Set(game.RunnerKeyHeader, key)
		res, err := http.DefaultClient.Do(req)
		if err != nil {
			t.Fatal(err)
		}
		res.Body.Close()
		return res.StatusCode
	}
	if st := post("wrong"); st != 403 {
		t.Fatalf("a wrong key = %d", st)
	}
	for range 2 {
		if st := post("k3y"); st != 204 {
			t.Fatalf("the runners' key = %d", st)
		}
	}
	var me struct {
		Progress struct{ XP int64 }
		Routes   []store.RouteBadge
	}
	if st := ana.do("GET", "/api/v1/me", nil, &me); st != 200 {
		t.Fatalf("me = %d", st)
	}
	// 3.157 km × 10 + 10 m × 1 = 42 XP, once (no rides yet: the badge's alone).
	if len(me.Routes) != 1 || me.Routes[0].Map != "harbour_crit" || me.Routes[0].XP != 42 || me.Routes[0].At != 1_790_000_000_000 || me.Progress.XP != 42 {
		t.Fatalf("me %+v", me)
	}
}

// countedRooms: two riding a route's open room, three more in private rooms.
type countedRooms struct{}

func (countedRooms) Lobbies() []game.Lobby                 { return []game.Lobby{{Map: "loop", Riders: 2, Bots: 5}} }
func (countedRooms) Riding([]string) map[string]game.Where { return map[string]game.Where{} }
func (countedRooms) People() int                           { return 5 }

// The lobbies list the open rooms by route; "on the road now" counts everyone riding, those in
// private rooms (a group ride, a race, their own route) too.
func TestLobbiesCountEveryoneOnTheRoad(t *testing.T) {
	e := newEnv(t, plans.Free, func(o *Options) { o.Rooms = countedRooms{} })
	var got struct {
		Riding, People int
		Lobbies        []game.Lobby
	}
	if st := e.rider().do("GET", "/api/v1/lobbies", nil, &got); st != 200 || got.Riding != 2 || got.People != 5 || len(got.Lobbies) != 1 {
		t.Fatalf("%d %+v", st, got)
	}
}

// tallyRooms counts how often the runners are asked.
type tallyRooms struct{ asked *int }

func (r tallyRooms) Lobbies() []game.Lobby {
	*r.asked++
	return []game.Lobby{{Map: "loop", Riders: *r.asked}}
}
func (tallyRooms) Riding([]string) map[string]game.Where { return map[string]game.Where{} }
func (r tallyRooms) People() int                         { return *r.asked }

// Every open home page asks for the lobbies every 3 s: the runners are asked at most every 2 s, not
// twice for each page's every ask.
func TestLobbiesAskTheRunnersOnceForEveryone(t *testing.T) {
	asked := 0
	e := newEnv(t, plans.Free, func(o *Options) { o.Rooms = tallyRooms{&asked} })
	at := time.UnixMilli(1_790_000_000_000)
	e.api.now = func() time.Time { return at }
	var got struct{ Riding int }
	for i := 0; i < 3; i++ {
		if st := e.rider().do("GET", "/api/v1/lobbies", nil, &got); st != 200 || got.Riding != 1 || asked != 1 {
			t.Fatalf("ask %d: %d riding %d, runners asked %d", i, st, got.Riding, asked)
		}
	}
	at = at.Add(2 * time.Second)
	if st := e.rider().do("GET", "/api/v1/lobbies", nil, &got); st != 200 || got.Riding != 2 || asked != 2 {
		t.Fatalf("2 s on: %d riding %d, runners asked %d", st, got.Riding, asked)
	}
}

// slowRooms: a runner that doesn't answer, as game.Directory meets one: Lobbies and People each wait
// out its 1 s timeout.
type slowRooms struct{ asked *atomic.Int32 }

func (r slowRooms) Lobbies() []game.Lobby {
	r.asked.Add(1)
	time.Sleep(time.Second)
	return []game.Lobby{}
}
func (slowRooms) Riding([]string) map[string]game.Where { return map[string]game.Where{} }
func (slowRooms) People() int                           { time.Sleep(time.Second); return 0 }

// Four home pages ask at once while a runner is down: one ask of the runners answers them all (the
// answer timed before the asks, the pages queued behind it each asked again: 8 s for the last).
func TestLobbiesWhileARunnerHangs(t *testing.T) {
	var asked atomic.Int32
	e := newEnv(t, plans.Free, func(o *Options) { o.Rooms = slowRooms{&asked} })
	var wg sync.WaitGroup
	t0 := time.Now()
	for i := 0; i < 4; i++ {
		wg.Add(1)
		go func() {
			defer wg.Done()
			if res, err := http.Get(e.srv.URL + "/api/v1/lobbies"); err == nil {
				res.Body.Close()
			}
		}()
		time.Sleep(50 * time.Millisecond)
	}
	wg.Wait()
	if asked.Load() != 1 || time.Since(t0) > 3*time.Second {
		t.Fatalf("runners asked %d times, the last answer after %v", asked.Load(), time.Since(t0))
	}
}

// panicRooms panics at its first ask.
type panicRooms struct{ asked *atomic.Int32 }

func (r panicRooms) Lobbies() []game.Lobby {
	if r.asked.Add(1) == 1 {
		panic("a room's count panics")
	}
	return []game.Lobby{}
}
func (panicRooms) Riding([]string) map[string]game.Where { return map[string]game.Where{} }
func (panicRooms) People() int                           { return 0 }

// A panic counting the rooms (net/http recovers it) leaves the lobbies answering.
func TestLobbiesAfterAPanic(t *testing.T) {
	var asked atomic.Int32
	e := newEnv(t, plans.Free, func(o *Options) { o.Rooms = panicRooms{&asked} })
	ask := func() {
		defer func() { recover() }()
		e.api.lobbies(httptest.NewRecorder(), httptest.NewRequest("GET", "/api/v1/lobbies", nil))
	}
	ask()
	done := make(chan struct{})
	go func() { ask(); close(done) }()
	select {
	case <-done:
	case <-time.After(time.Second):
		t.Fatal("after one panic in the rooms' count the lobbies never answer again")
	}
}
