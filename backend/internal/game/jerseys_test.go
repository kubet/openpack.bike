package game

import (
	"context"
	"strings"
	"sync"
	"testing"
	"time"
)

// A route's sprint and climb leaders wear their jerseys in its rooms: the sprint's first when one
// leads both; a guest and a bot never; a change is told to everyone, and a newcomer sees who wears
// what. A keyboard leader isn't one (the store counts the trainer's board only).
func TestJerseysGoToTheSegmentsLeaders(t *testing.T) {
	g := make([]float64, 256)
	segs := []EnvSegment{{ID: "hill", StartS: 100, EndS: 400, Kind: "kom"}, {ID: "dash", StartS: 500, EndS: 700, Kind: "sprint"}, {ID: "down", StartS: 800, EndS: 900, Kind: "descent"}}
	room := NewRoom(Env{Map: "loop", Length: 2000, Closed: true, Grades: g, Headwinds: g, Segments: segs}, func() int64 { return 1_800_000_000_000 }, false)
	ana, ben := &recorder{}, &recorder{}
	room.Join(ana, JoinInfo{ID: "a", Name: "Ana", UserID: "u-ana"})
	room.Join(ben, JoinInfo{ID: "b", Name: "Ben", UserID: "u-ben"})
	room.Join(&recorder{}, JoinInfo{ID: "z", Name: "Zed"})
	room.mu.Lock()
	room.setJerseys(map[string]string{"hill": "u-ana", "dash": "u-ana", "down": "u-ben"})
	room.mu.Unlock()
	if a, b := room.riders[0].Jersey, room.riders[1].Jersey; a != "sprint" || b != "" {
		t.Fatalf("Ana %q, Ben %q", a, b)
	}
	// The room's first look says what was: quietly.
	if got := jerseyMessages(ben); len(got) != 1 || got[0] != "a:sprint:quiet" {
		t.Fatalf("Ben was told %v", got)
	}
	// Ben takes the climb: told once; Ana keeps the sprint (nothing new said of her).
	room.mu.Lock()
	room.setJerseys(map[string]string{"hill": "u-ben", "dash": "u-ana"})
	room.mu.Unlock()
	if got := jerseyMessages(ana); len(got) != 2 || got[1] != "b:kom" {
		t.Fatalf("Ana was told %v", got)
	}
	// Cy beats Ben up the climb: Ben's jersey is beaten (said so), Cy's won.
	room.Join(&recorder{}, JoinInfo{ID: "c0", Name: "Cy", UserID: "u-cy"})
	room.mu.Lock()
	room.setJerseys(map[string]string{"hill": "u-cy", "dash": "u-ana"})
	room.setJerseys(map[string]string{"hill": "u-ben", "dash": "u-ana"})
	room.mu.Unlock()
	room.Leave("c0")
	if got := jerseyMessages(ana); len(got) != 6 || got[2] != "b::beaten" || got[3] != "c0:kom" || got[4] != "b:kom" || got[5] != "c0::beaten" {
		t.Fatalf("Ana was told %v", got)
	}
	// A newcomer sees both in the roster; Ben, back after a dropped line, is told his own.
	cy, ben2 := &recorder{}, &recorder{}
	room.Join(cy, JoinInfo{ID: "c", Name: "Cy", UserID: "u-cy"})
	room.Leave("b")
	room.Join(ben2, JoinInfo{ID: "b2", Name: "Ben", UserID: "u-ben"})
	if got := jerseyMessages(ben2); len(got) != 1 || got[0] != "b2:kom:quiet" {
		t.Fatalf("Ben back was told %v", got)
	}
	roster := map[string]any{}
	for _, m := range cy.got {
		if v, ok := m.(map[string]any); ok && v["t"] == "join" {
			rider := v["rider"].(map[string]any)
			roster[rider["id"].(string)] = rider["jersey"]
		}
	}
	if roster["a"] != "sprint" || roster["b"] != "kom" || roster["z"] != nil || roster["b2"] != "kom" {
		t.Fatalf("roster %v", roster)
	}
	// Ana's time ages off the board: her jersey goes, said to everyone (not beaten: no one was faster).
	room.mu.Lock()
	room.setJerseys(map[string]string{"hill": "u-ben"})
	room.mu.Unlock()
	if got := jerseyMessages(cy); len(got) != 1 || got[0] != "a:" {
		t.Fatalf("Cy was told %v", got)
	}
}

// The room asks for its leaders as it starts and again soon after one of its riders sets a time.
func TestARoomLooksForItsLeaders(t *testing.T) {
	g := make([]float64, 256)
	room := NewRoom(Env{Map: "loop", Length: 2000, Closed: true, Grades: g, Headwinds: g, Segments: []EnvSegment{{ID: "dash", StartS: 500, EndS: 700, Kind: "sprint"}}}, nil, false)
	var mu sync.Mutex
	asked := 0
	room.Leaders = func(ctx context.Context, mapName string) (map[string]string, error) {
		mu.Lock()
		defer mu.Unlock()
		asked++
		return map[string]string{"dash": "u-ana"}, nil
	}
	room.Join(&recorder{}, JoinInfo{ID: "a", Name: "Ana", UserID: "u-ana"})
	room.Start()
	room.watchJerseys()
	defer room.Stop()
	wait := func(n int) bool {
		for end := time.Now().Add(jerseyAfter + 2*time.Second); time.Now().Before(end); time.Sleep(20 * time.Millisecond) {
			mu.Lock()
			done := asked >= n
			mu.Unlock()
			if done {
				return true
			}
		}
		return false
	}
	if !wait(1) {
		t.Fatal("not asked at the start")
	}
	// (The look sets the jersey after asking: waited for under the room's lock.)
	jersey := ""
	for end := time.Now().Add(2 * time.Second); jersey == "" && time.Now().Before(end); time.Sleep(20 * time.Millisecond) {
		room.mu.Lock()
		jersey = room.riders[0].Jersey
		room.mu.Unlock()
	}
	room.mu.Lock()
	room.jerseySoon()
	room.mu.Unlock()
	if jersey != "sprint" || !wait(2) {
		t.Fatalf("jersey %q, asked again: %v", jersey, wait(2))
	}
	// A route without a sprint or a climb: never asked.
	plain := NewRoom(Env{Map: "flat", Length: 2000, Closed: true, Grades: g, Headwinds: g}, nil, false)
	plain.Leaders = func(context.Context, string) (map[string]string, error) { t.Fatal("asked"); return nil, nil }
	plain.watchJerseys()
}

// jerseyMessages: the jersey messages a connection got, as "id:kind[:quiet][:beaten]".
func jerseyMessages(c *recorder) []string {
	var out []string
	for _, m := range c.got {
		if v, ok := m.(map[string]any); ok && v["t"] == "jersey" {
			k, _ := v["jersey"].(string)
			line := v["id"].(string) + ":" + k
			if v["quiet"] == true {
				line += ":quiet"
			}
			if v["beaten"] == true {
				line += ":beaten"
			}
			if led, ok := v["led"].(string); ok {
				line += ":led " + led
			}
			out = append(out, line)
		}
	}
	return out
}

// A jersey lookup that panics leaves the room riding (no one recovers its goroutine's panic: it took
// every room and the API down).
func TestAJerseyLookupThatPanicsLeavesTheRoom(t *testing.T) {
	g := make([]float64, 256)
	room := NewRoom(Env{Map: "loop", Length: 2000, Closed: true, Grades: g, Headwinds: g, Segments: []EnvSegment{{ID: "dash", StartS: 500, EndS: 700, Kind: "sprint"}}}, nil, false)
	asked := make(chan struct{}, 1)
	room.Leaders = func(context.Context, string) (map[string]string, error) {
		asked <- struct{}{}
		panic("a lookup that panics")
	}
	room.Join(&recorder{}, JoinInfo{ID: "a", Name: "Ana", UserID: "u-ana"})
	room.Start()
	defer room.Stop()
	room.watchJerseys()
	<-asked
	time.Sleep(100 * time.Millisecond)
	if room.Humans() != 1 {
		t.Fatal("the room went with the lookup")
	}
}

// The sprint's jersey comes first: its wearer who takes the climb as well keeps it, and is told
// alone that they lead the climb (they heard nothing); the room isn't told of it. Taking both at
// once, the sprint's is won and the climb said.
func TestASprintJerseyWearerWhoTakesTheClimbIsTold(t *testing.T) {
	g := make([]float64, 256)
	segs := []EnvSegment{{ID: "hill", StartS: 100, EndS: 400, Kind: "kom"}, {ID: "dash", StartS: 500, EndS: 700, Kind: "sprint"}}
	room := NewRoom(Env{Map: "loop", Length: 2000, Closed: true, Grades: g, Headwinds: g, Segments: segs}, func() int64 { return 1_800_000_000_000 }, false)
	ana, ben, cy := &recorder{}, &recorder{}, &recorder{}
	room.Join(ana, JoinInfo{ID: "a", Name: "Ana", UserID: "u-ana"})
	room.Join(ben, JoinInfo{ID: "b", Name: "Ben", UserID: "u-ben"})
	room.Join(cy, JoinInfo{ID: "c", Name: "Cy", UserID: "u-cy"})
	room.mu.Lock()
	room.setJerseys(map[string]string{"dash": "u-ana", "hill": "u-ben"})
	room.setJerseys(map[string]string{"dash": "u-ana", "hill": "u-ana"})
	room.setJerseys(map[string]string{"dash": "u-ana", "hill": "u-ana"})
	room.setJerseys(map[string]string{"dash": "u-cy", "hill": "u-cy"})
	room.mu.Unlock()
	if got := strings.Join(jerseyMessages(ana), " "); got != "a:sprint:quiet b:kom:quiet a:sprint:led kom b::beaten a::beaten c:sprint" {
		t.Fatalf("Ana was told %v", got)
	}
	if got := strings.Join(jerseyMessages(ben), " "); got != "a:sprint:quiet b:kom:quiet b::beaten a::beaten c:sprint" {
		t.Fatalf("Ben was told %v", got)
	}
	if got := strings.Join(jerseyMessages(cy), " "); got != "a:sprint:quiet b:kom:quiet b::beaten a::beaten c:sprint c:sprint:led kom" {
		t.Fatalf("Cy was told %v", got)
	}
}
