package game

import (
	"bytes"
	"context"
	"encoding/json"
	"net/http/httptest"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	"github.com/coder/websocket"

	"openpack/backend/internal/auth"
)

func flatLoop(context.Context, string) (Env, error) {
	g := make([]float64, 256)
	return Env{Length: 2000, Closed: true, Grades: g, Headwinds: g}, nil
}

// A rider joins through the endpoint as the game server does: welcome, the pack, a lobby listed,
// the account seen riding; leaving empties the lobby.
func TestRidersJoinThroughTheRoomsEndpoint(t *testing.T) {
	hub := NewHub(flatLoop, func(_ context.Context, token string) (string, string, bool) {
		return "u_ana", "Ana", token == "good"
	}, true)
	srv := httptest.NewServer(hub)
	defer srv.Close()
	ctx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
	defer cancel()
	c, _, err := websocket.Dial(ctx, "ws"+strings.TrimPrefix(srv.URL, "http"), nil)
	if err != nil {
		t.Fatal(err)
	}
	hello, _ := json.Marshal(Hello{T: "hello", V: 1, ID: "abc-1", Name: "typed", Map: "loop", Session: "good"})
	c.Write(ctx, websocket.MessageText, hello)
	seen := map[string]int{}
	names := []string{}
	for seen["snap"] < 3 {
		_, data, err := c.Read(ctx)
		if err != nil {
			t.Fatal(err)
		}
		var m struct {
			T     string                `json:"t"`
			ID    string                `json:"id"`
			Rider struct{ Name string } `json:"rider"`
		}
		json.Unmarshal(data, &m)
		seen[m.T]++
		if m.T == "join" {
			names = append(names, m.Rider.Name)
		}
		if m.T == "welcome" && m.ID != "abc-1" {
			t.Fatalf("welcome id %q", m.ID)
		}
	}
	if seen["welcome"] != 1 || len(names) < len(Pack) {
		t.Fatalf("messages %v, joins %v", seen, names)
	}
	if l := hub.Lobbies(); len(l) != 1 || l[0].Riders != 1 || l[0].Bots != len(Pack) || l[0].Map != "loop" {
		t.Fatalf("lobbies %+v", l)
	}
	if r := hub.Riding([]string{"u_ana", "u_other"}); r["u_ana"].Map != "loop" || len(r) != 1 {
		t.Fatalf("riding %v", r)
	}
	c.Close(websocket.StatusNormalClosure, "")
	deadline := time.Now().Add(3 * time.Second)
	for len(hub.Lobbies()) > 0 && time.Now().Before(deadline) {
		time.Sleep(20 * time.Millisecond)
	}
	if len(hub.Lobbies()) != 0 || len(hub.Riding([]string{"u_ana"})) != 0 {
		t.Fatalf("after leaving: lobbies %+v", hub.Lobbies())
	}
}

func TestTheRoomsEndpointOnlyTakesTheGameServer(t *testing.T) {
	hub := NewHub(flatLoop, nil, true)
	srv := httptest.NewServer(hub)
	defer srv.Close()
	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()
	_, res, err := websocket.Dial(ctx, "ws"+strings.TrimPrefix(srv.URL, "http"), &websocket.DialOptions{HTTPHeader: map[string][]string{"X-Forwarded-For": {"203.0.113.5"}}})
	if err == nil || res == nil || res.StatusCode != 403 {
		t.Fatalf("a forwarded (public) request was let in: %v", err)
	}
}

// A private room's link drops a friend next to the group; the room is never listed as a lobby.
func TestPrivateRoomsStartFriendsTogether(t *testing.T) {
	hub := NewHub(flatLoop, func(_ context.Context, token string) (string, string, bool) {
		switch token {
		case "ana":
			return "u_ana", "Ana", true
		case "ben":
			return "u_ben", "Ben", true
		}
		return "", "", false
	}, false)
	srv := httptest.NewServer(hub)
	defer srv.Close()
	ctx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
	defer cancel()
	join := func(h Hello) (*websocket.Conn, map[string]float64) {
		c, _, err := websocket.Dial(ctx, "ws"+strings.TrimPrefix(srv.URL, "http"), nil)
		if err != nil {
			t.Fatal(err)
		}
		b, _ := json.Marshal(h)
		c.Write(ctx, websocket.MessageText, b)
		pos := map[string]float64{}
		for len(pos) == 0 {
			_, data, err := c.Read(ctx)
			if err != nil {
				t.Fatal(err)
			}
			var m struct {
				T      string `json:"t"`
				Riders []struct {
					ID string  `json:"id"`
					S  float64 `json:"s"`
				} `json:"riders"`
			}
			json.Unmarshal(data, &m)
			if m.T == "snap" {
				for _, r := range m.Riders {
					pos[r.ID] = r.S
				}
			}
		}
		return c, pos
	}
	s := 900.0
	host, _ := join(Hello{T: "hello", V: 1, ID: "host-1", Name: "Ana", Map: "loop", Room: "abc123xyz", Session: "ana", At: &At{S: &s}})
	defer host.CloseNow()
	// Ana alone in her room: her friends may join her there.
	if w := hub.Riding([]string{"u_ana"})["u_ana"]; w.Map != "loop" || w.Room != "abc123xyz" || w.Private {
		t.Fatalf("where Ana rides alone: %+v", w)
	}
	guest, pos := join(Hello{T: "hello", V: 1, ID: "guest-1", Name: "Ben", Map: "loop", Room: "abc123xyz", Session: "ben"})
	defer guest.CloseNow()
	if d := pos["host-1"] - pos["guest-1"]; d < 2 || d > 8 {
		t.Fatalf("guest starts %.1f m behind the host, want about 4 (host %.1f, guest %.1f)", d, pos["host-1"], pos["guest-1"])
	}
	if l := hub.Lobbies(); len(l) != 0 {
		t.Fatalf("a private room was listed: %+v", l)
	}
	// With Ben there, the room's link is theirs to share: her friends see a private ride, no code.
	if w := hub.Riding([]string{"u_ana"})["u_ana"]; w.Map != "loop" || w.Room != "" || !w.Private {
		t.Fatalf("where Ana rides with Ben: %+v", w)
	}
}

// A rider's own route is private: two riders on the same imported route without an invite ride
// alone (each with the pack), and neither is listed as a lobby; an invite's code still joins them.
func TestOwnRoutesArePrivate(t *testing.T) {
	hub := NewHub(flatLoop, func(_ context.Context, token string) (string, string, bool) {
		return "u_" + token, token, token != ""
	}, false)
	srv := httptest.NewServer(hub)
	defer srv.Close()
	ctx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
	defer cancel()
	const route = "route_0123456789abcdef0123456789abcdef"
	join := func(h Hello) (*websocket.Conn, map[string]bool) {
		c, _, err := websocket.Dial(ctx, "ws"+strings.TrimPrefix(srv.URL, "http"), nil)
		if err != nil {
			t.Fatal(err)
		}
		b, _ := json.Marshal(h)
		c.Write(ctx, websocket.MessageText, b)
		for {
			_, data, err := c.Read(ctx)
			if err != nil {
				t.Fatal(err)
			}
			var m struct {
				T      string                `json:"t"`
				Riders []struct{ ID string } `json:"riders"`
			}
			json.Unmarshal(data, &m)
			if m.T == "snap" {
				ids := map[string]bool{}
				for _, r := range m.Riders {
					ids[r.ID] = true
				}
				return c, ids
			}
		}
	}
	a, _ := join(Hello{T: "hello", V: 1, ID: "a-1", Name: "Ana", Map: route})
	defer a.CloseNow()
	b, seen := join(Hello{T: "hello", V: 1, ID: "b-1", Name: "Ben", Map: route})
	defer b.CloseNow()
	if seen["a-1"] {
		t.Fatal("a stranger on the same imported route shared the room")
	}
	if l := hub.Lobbies(); len(l) != 0 {
		t.Fatalf("own routes were listed: %+v", l)
	}
	// With an invite's code, both are in one room (riding together: for accounts).
	c, _ := join(Hello{T: "hello", V: 1, ID: "c-1", Name: "Cleo", Map: route, Room: "invite42", Session: "cleo"})
	defer c.CloseNow()
	_, seen = join(Hello{T: "hello", V: 1, ID: "d-1", Name: "Dan", Map: route, Room: "invite42", Session: "dan"})
	if !seen["c-1"] {
		t.Fatal("an invite's code did not join the host's room")
	}
	// The catalog's routes stay open: two riders there share the road.
	e, _ := join(Hello{T: "hello", V: 1, ID: "e-1", Name: "Eva", Map: "loop"})
	defer e.CloseNow()
	if _, seen = join(Hello{T: "hello", V: 1, ID: "f-1", Name: "Finn", Map: "loop"}); !seen["e-1"] {
		t.Fatal("the open road was split")
	}
}

// joinAs says hello through the endpoint and reads up to the welcome (returning the names already
// riding) or a refusal (its code).
func joinAs(t *testing.T, ctx context.Context, url string, hello Hello) (c *websocket.Conn, names []string, refused string) {
	t.Helper()
	c, _, err := websocket.Dial(ctx, url, nil)
	if err != nil {
		t.Fatal(err)
	}
	hello.T, hello.V, hello.Map = "hello", 1, "loop"
	b, _ := json.Marshal(hello)
	c.Write(ctx, websocket.MessageText, b)
	for {
		_, data, err := c.Read(ctx)
		if err != nil {
			t.Fatal(err)
		}
		var m struct {
			T, Code string
			Rider   struct{ Name string } `json:"rider"`
		}
		json.Unmarshal(data, &m)
		switch m.T {
		case "err":
			return c, nil, m.Code
		case "join":
			names = append(names, m.Rider.Name)
		case "snap":
			return c, names, ""
		}
	}
}

// A room takes MaxRoomPeople: a public route's next rider rides in its next room (one lobby still),
// someone joining a friend in the friend's room, a private room's next is turned away; at
// MaxPeople the runner turns everyone away.
func TestRoomsHoldTheirLimits(t *testing.T) {
	users := map[string]string{"t_ana": "u_ana", "t_cy": "u_cy", "t_ed": "u_ed", "t_fa": "u_fa", "t_gu": "u_gu"}
	hub := NewHub(flatLoop, func(_ context.Context, token string) (string, string, bool) {
		id, ok := users[token]
		return id, strings.TrimPrefix(id, "u_"), ok
	}, false)
	hub.MaxRoomPeople, hub.MaxPeople = 2, 7
	keyed := auth.NewKeyed(bytes.Repeat([]byte{9}, 32))
	hub.Tickets = &keyed
	srv := httptest.NewServer(hub)
	defer srv.Close()
	url := "ws" + strings.TrimPrefix(srv.URL, "http")
	ctx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
	defer cancel()

	join := func(id, name, session, near, room string) ([]string, string) {
		h := Hello{ID: id, Name: name, Session: session, Room: room}
		if near != "" {
			h.Ticket = keyed.Ticket(auth.RideTicket{Map: "loop", Room: room, Near: near, Exp: time.Now().Add(time.Minute).UnixMilli()})
		}
		c, names, refused := joinAs(t, ctx, url, h)
		t.Cleanup(func() { c.CloseNow() })
		return names, refused
	}
	join("a", "", "t_ana", "", "")
	if names, _ := join("b", "Bo", "", "", ""); len(names) != 1 || names[0] != "ana" {
		t.Fatalf("Bo should ride with Ana, saw %v", names)
	}
	if names, _ := join("c", "", "t_cy", "", ""); len(names) != 0 {
		t.Fatalf("the route's first room is full: Cy should start the next, saw %v", names)
	}
	if names, _ := join("d", "Di", "", "u_cy", ""); len(names) != 1 || names[0] != "cy" {
		t.Fatalf("Di joins Cy, in Cy's room, saw %v", names)
	}
	if l := hub.Lobbies(); len(l) != 1 || l[0].Map != "loop" || l[0].Riders != 4 {
		t.Fatalf("one lobby of 4, got %+v", l)
	}
	join("e", "Ed", "t_ed", "", "friends01")
	if _, refused := join("f", "Fa", "t_fa", "", "friends01"); refused != "" {
		t.Fatalf("the private room's second: refused %q", refused)
	}
	if _, refused := join("g", "Gu", "t_gu", "", "friends01"); refused != "roomFull" {
		t.Fatalf("a full private room turns its next away, got %q", refused)
	}
	if names, refused := join("h", "Hi", "", "", ""); refused != "" || len(names) != 0 {
		t.Fatalf("the route's two rooms are full: Hi starts a third, saw %v (refused %q)", names, refused)
	}
	if _, refused := join("i", "Io", "", "", ""); refused != "full" {
		t.Fatalf("7 people in: the runner turns the 8th away, got %q", refused)
	}
	if l := hub.Load(); l.People != 7 || l.MaxPeople != 7 || l.MaxRoomPeople != 2 {
		t.Fatalf("load %+v", l)
	}
}

// A rider coming back (the same seat) to a route riding in two rooms goes back to the room holding
// their seat, though the first room has a place again by then: their race is there.
func TestAReconnectGoesBackToItsSeat(t *testing.T) {
	hub := NewHub(flatLoop, nil, false)
	hub.MaxRoomPeople = 2
	srv := httptest.NewServer(hub)
	defer srv.Close()
	url := "ws" + strings.TrimPrefix(srv.URL, "http")
	ctx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
	defer cancel()
	join := func(id, name, seat string) (*websocket.Conn, []string) {
		c, names, refused := joinAs(t, ctx, url, Hello{ID: id, Name: name, Seat: seat})
		if refused != "" {
			t.Fatalf("%s refused: %q", name, refused)
		}
		t.Cleanup(func() { c.CloseNow() })
		return c, names
	}
	ana, _ := join("a", "Ana", "seat-ana-0123456789")
	join("b", "Bo", "seat-bo-01234567890")
	join("c", "Cy", "seat-cy-01234567890")
	join("d", "Di", "seat-di-01234567890")
	ana.Close(websocket.StatusNormalClosure, "")
	deadline := time.Now().Add(3 * time.Second)
	for time.Now().Before(deadline) {
		if l := hub.Lobbies(); len(l) == 1 && l[0].Riders == 3 {
			break
		}
		time.Sleep(20 * time.Millisecond)
	}
	if _, names := join("c", "Cy", "seat-cy-01234567890"); len(names) != 1 || names[0] != "Di" {
		t.Fatalf("Cy should be back in the second room with Di, saw %v", names)
	}
	if l := hub.Lobbies(); len(l) != 1 || l[0].Riders != 3 {
		t.Fatalf("Cy taken over, not a fourth rider: %+v", l)
	}
}

// A signed-in rider whose account stood heavier this week races at that weight: the race says so.
func TestARaceHoldsTheWeeksHighestWeight(t *testing.T) {
	hub := NewHub(flatLoop, func(_ context.Context, token string) (string, string, bool) {
		return "u_ana", "Ana", token == "t_ana"
	}, false)
	hub.RaceWeight = func(_ context.Context, id string) (float64, bool) { return 80, id == "u_ana" }
	srv := httptest.NewServer(hub)
	defer srv.Close()
	ctx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
	defer cancel()
	kg := 75.0
	c, _, refused := joinAs(t, ctx, "ws"+strings.TrimPrefix(srv.URL, "http"), Hello{ID: "a", Session: "t_ana", WeightKg: &kg})
	defer c.CloseNow()
	if refused != "" {
		t.Fatal(refused)
	}
	c.Write(ctx, websocket.MessageText, []byte(`{"t":"race","action":"start","distance":1000}`))
	for {
		_, data, err := c.Read(ctx)
		if err != nil {
			t.Fatal(err)
		}
		var m struct {
			T    string
			Race *struct {
				Entrants []struct {
					ID string
					Kg float64
				}
			}
		}
		json.Unmarshal(data, &m)
		if m.T == "race" && m.Race != nil {
			if len(m.Race.Entrants) != 1 || m.Race.Entrants[0].Kg != 80 {
				t.Fatalf("entrants %+v, want Ana at 80 kg", m.Race.Entrants)
			}
			return
		}
	}
}

// A v2 client: its welcome names its slot, and its snapshots come as binary WebSocket messages
// naming riders by slot (a v1 client beside it still gets JSON).
func TestAVersion2ClientGetsBinarySnapshots(t *testing.T) {
	hub := NewHub(flatLoop, nil, false)
	srv := httptest.NewServer(hub)
	defer srv.Close()
	url := "ws" + strings.TrimPrefix(srv.URL, "http")
	ctx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
	defer cancel()
	v1, _, _ := joinAs(t, ctx, url, Hello{ID: "old", Name: "Old"})
	defer v1.CloseNow()
	c, _, err := websocket.Dial(ctx, url, nil)
	if err != nil {
		t.Fatal(err)
	}
	defer c.CloseNow()
	b, _ := json.Marshal(Hello{T: "hello", V: 2, ID: "new", Name: "New", Map: "loop"})
	c.Write(ctx, websocket.MessageText, b)
	slot := -1
	for {
		kind, data, err := c.Read(ctx)
		if err != nil {
			t.Fatal(err)
		}
		if kind == websocket.MessageText {
			var m struct {
				T    string
				Slot *int
			}
			json.Unmarshal(data, &m)
			if m.T == "welcome" && m.Slot != nil {
				slot = *m.Slot
			}
			if m.T == "snap" {
				t.Fatal("a v2 client got a JSON snapshot")
			}
			continue
		}
		snap := decodeBinarySnap(data)
		riders := snap["riders"].([]any)
		if slot != 1 || len(riders) != 2 || riders[1].(map[string]any)["slot"] != float64(slot) {
			t.Fatalf("slot %d, snapshot %v", slot, snap)
		}
		return
	}
}

// A group ride's room (a "grp" code, the Group tab's link) is for riders with an account: a guest is
// told why at its door and goes no further; the signed-in rider rides in it; a private room by any
// other code (a rider's own route, a test's) still takes a guest.
func TestGroupRidesAreForAccounts(t *testing.T) {
	hub := NewHub(flatLoop, func(_ context.Context, token string) (string, string, bool) {
		if token == "ana" {
			return "u_ana", "Ana", true
		}
		return "", "", false
	}, false)
	srv := httptest.NewServer(hub)
	defer srv.Close()
	ctx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
	defer cancel()
	first := func(h Hello) (string, string) {
		c, _, err := websocket.Dial(ctx, "ws"+strings.TrimPrefix(srv.URL, "http"), nil)
		if err != nil {
			t.Fatal(err)
		}
		defer c.CloseNow()
		b, _ := json.Marshal(h)
		c.Write(ctx, websocket.MessageText, b)
		for {
			_, data, err := c.Read(ctx)
			if err != nil {
				t.Fatal(err)
			}
			var m struct{ T, Code, Msg string }
			json.Unmarshal(data, &m)
			if m.T == "err" || m.T == "snap" || m.T == "welcome" {
				return m.T, m.Code + " " + m.Msg
			}
		}
	}
	if kind, why := first(Hello{T: "hello", V: 1, ID: "guest-1", Name: "Ben", Map: "loop", Room: "grpab3cd5ef"}); kind != "err" || !strings.HasPrefix(why, "account Group rides are for riders with an account") {
		t.Fatalf("a guest at a group ride: %s %q", kind, why)
	}
	if kind, why := first(Hello{T: "hello", V: 1, ID: "host-1", Name: "Ana", Map: "loop", Room: "grpab3cd5ef", Session: "ana"}); kind == "err" {
		t.Fatalf("the signed-in rider refused: %q", why)
	}
	if kind, why := first(Hello{T: "hello", V: 1, ID: "guest-2", Name: "Cy", Map: "loop", Room: "abc123xyz"}); kind == "err" {
		t.Fatalf("a guest refused a private room of their own: %q", why)
	}
	// A private room with someone riding in it is a group ride too, whatever its code: a guest's own
	// route's link, a typed code. Back on their seat (a reconnect), a guest who rode there is in.
	stay := func(h Hello) *websocket.Conn {
		c, _, refused := joinAs(t, ctx, "ws"+strings.TrimPrefix(srv.URL, "http"), h)
		if refused != "" {
			t.Fatalf("%s refused: %s", h.ID, refused)
		}
		return c
	}
	host := stay(Hello{ID: "guest-3", Name: "Di", Room: "dilink1", Seat: "seat-of-di-0123456789"})
	defer host.CloseNow()
	if kind, why := first(Hello{T: "hello", V: 1, ID: "guest-4", Name: "Ed", Map: "loop", Room: "dilink1"}); kind != "err" || !strings.HasPrefix(why, "account ") {
		t.Fatalf("a guest at a room with a guest in it: %s %q", kind, why)
	}
	ana := stay(Hello{ID: "ana-2", Name: "Ana", Room: "dilink1", Session: "ana"})
	defer ana.CloseNow()
	host.CloseNow()
	time.Sleep(100 * time.Millisecond)
	back := stay(Hello{ID: "guest-3b", Name: "Di", Room: "dilink1", Seat: "seat-of-di-0123456789"})
	back.CloseNow()
}

// Starting next to someone is for their friends: the account comes in the API's ticket (which names
// only a friend's), never from the hello, so a stranger who learned an account id can't ride up to it.
func TestOnlyAFriendStartsNextToYou(t *testing.T) {
	keyed := auth.NewKeyed(bytes.Repeat([]byte{9}, 32))
	hub := NewHub(flatLoop, func(_ context.Context, token string) (string, string, bool) { return "u_ana", "Ana", token == "s_ana" }, false)
	hub.Tickets = &keyed
	srv := httptest.NewServer(hub)
	defer srv.Close()
	url := "ws" + strings.TrimPrefix(srv.URL, "http")
	ctx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
	defer cancel()
	// Joins with this hello (raw: a client may send any field) and reads where the room put it.
	at := func(id string, hello map[string]any) float64 {
		c, _, err := websocket.Dial(ctx, url, nil)
		if err != nil {
			t.Fatal(err)
		}
		t.Cleanup(func() { c.CloseNow() })
		hello["t"], hello["v"], hello["id"], hello["map"] = "hello", 1, id, "loop"
		b, _ := json.Marshal(hello)
		c.Write(ctx, websocket.MessageText, b)
		for {
			_, data, err := c.Read(ctx)
			if err != nil {
				t.Fatal(err)
			}
			var m struct {
				T      string `json:"t"`
				Riders []struct {
					ID string  `json:"id"`
					S  float64 `json:"s"`
				} `json:"riders"`
			}
			json.Unmarshal(data, &m)
			for _, r := range m.Riders {
				if m.T == "snap" && r.ID == id {
					return r.S
				}
			}
		}
	}
	at("ana-1", map[string]any{"name": "Ana", "session": "s_ana", "at": map[string]any{"s": 900}})
	exp := time.Now().Add(time.Minute).UnixMilli()
	if s := at("mal-1", map[string]any{"name": "Mal", "near": "u_ana", "ticket": keyed.Ticket(auth.RideTicket{Map: "loop", Exp: exp})}); s > 10 {
		t.Fatalf("a stranger naming Ana's account started at %.0f m, next to her", s)
	}
	if s := at("ben-1", map[string]any{"name": "Ben", "ticket": keyed.Ticket(auth.RideTicket{Map: "loop", Near: "u_ana", Exp: exp})}); s < 890 || s > 900 {
		t.Fatalf("her friend started at %.0f m, not on her wheel at 900", s)
	}
}

// A tick that panics ends its room alone (the process, the API and every other room ride on): the
// rider's connection closes and they come back to a new room on the same route.
func TestACrashedRoomEndsAlone(t *testing.T) {
	hub := NewHub(flatLoop, func(context.Context, string) (string, string, bool) { return "", "", false }, true)
	srv := httptest.NewServer(hub)
	defer srv.Close()
	ctx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
	defer cancel()
	ride := func() (*websocket.Conn, *Room) {
		c, _, err := websocket.Dial(ctx, "ws"+strings.TrimPrefix(srv.URL, "http"), nil)
		if err != nil {
			t.Fatal(err)
		}
		hello, _ := json.Marshal(Hello{T: "hello", V: 1, ID: "abc-1", Name: "typed", Map: "loop"})
		c.Write(ctx, websocket.MessageText, hello)
		for {
			_, data, err := c.Read(ctx)
			if err != nil {
				t.Fatal(err)
			}
			var m struct{ T string }
			if json.Unmarshal(data, &m) == nil && m.T == "snap" {
				break
			}
		}
		hub.mu.Lock()
		defer hub.mu.Unlock()
		if len(hub.rooms) != 1 {
			t.Fatalf("%d rooms", len(hub.rooms))
		}
		for _, e := range hub.rooms {
			return c, e.room
		}
		return nil, nil
	}
	c, room := ride()
	var once atomic.Bool
	room.mu.Lock()
	clock := room.now
	room.now = func() int64 {
		if once.CompareAndSwap(false, true) {
			panic("a step that panics")
		}
		return clock()
	}
	room.mu.Unlock()
	for {
		if _, _, err := c.Read(ctx); err != nil {
			break
		}
	}
	if ctx.Err() != nil || !room.crashed.Load() {
		t.Fatal("the crashed room kept its rider")
	}
	again, next := ride()
	defer again.Close(websocket.StatusNormalClosure, "")
	if next == room {
		t.Fatal("the rider came back to the crashed room")
	}
}

// One in 32,768 server-made codes began "grp": a guest on their own route was refused as at a group ride.
func TestRoomCodesNeverReadAsAGroupRide(t *testing.T) {
	for i := 0; i < 300_000; i++ {
		if c := newRoomCode(); groupRoom.MatchString(c) {
			t.Fatalf("code %q reads as a group ride's", c)
		}
	}
}
