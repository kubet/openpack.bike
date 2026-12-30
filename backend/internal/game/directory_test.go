package game

import (
	"bytes"
	"context"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"openpack/backend/internal/auth"
)

// A runner without a database: a rider is who their ticket says (for this route and room, unexpired);
// a ticket for another room is ignored. The API's directory lists both runners' lobbies and riders,
// asking with the runners' key.
func TestRunnersKnowRidersByTicketAndTheDirectoryListsThemAll(t *testing.T) {
	keyed := auth.NewKeyed(bytes.Repeat([]byte{9}, 32))
	runner := func() (*Hub, *httptest.Server) {
		h := NewHub(flatLoop, nil, false)
		h.Tickets, h.RunnerKey = &keyed, "k3y"
		mux := http.NewServeMux()
		mux.Handle("/rt/v1", h)
		mux.Handle("/rt/v1/lobbies", h.LobbiesHandler())
		mux.Handle("/rt/v1/riding", h.RidingHandler())
		mux.Handle("/rt/v1/load", h.LoadHandler())
		return h, httptest.NewServer(mux)
	}
	a, srvA := runner()
	_, srvB := runner()
	defer srvA.Close()
	defer srvB.Close()
	ctx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
	defer cancel()
	ticket := func(user, name, mapName, room string) string {
		return keyed.Ticket(auth.RideTicket{UserID: user, Name: name, Map: mapName, Room: room, Exp: time.Now().Add(time.Minute).UnixMilli()})
	}
	ws := func(s *httptest.Server) string { return "ws" + strings.TrimPrefix(s.URL, "http") + "/rt/v1" }
	c1, _, _ := joinAs(t, ctx, ws(srvA), Hello{ID: "a1", Name: "typed", Ticket: ticket("u_ana", "Ana", "loop", "")})
	defer c1.CloseNow()
	c2, _, _ := joinAs(t, ctx, ws(srvB), Hello{ID: "b1", Name: "Bo", Ticket: ticket("u_ben", "Ben", "loop", "elsewhere1")})
	defer c2.CloseNow()
	if r := a.Riding([]string{"u_ana"}); r["u_ana"].Map != "loop" {
		t.Fatalf("Ana by her ticket: %v", r)
	}
	dir := &Directory{Runners: []string{srvA.URL, srvB.URL}, Key: "k3y"}
	lobbies, riding := dir.Lobbies(), dir.Riding([]string{"u_ana", "u_ben"})
	if len(lobbies) != 1 || lobbies[0].Map != "loop" || lobbies[0].Riders != 2 {
		t.Fatalf("lobbies over both runners %+v", lobbies)
	}
	// Ben's ticket was for another room: he rides as a guest, not as u_ben.
	if riding["u_ana"].Map != "loop" || len(riding) != 1 {
		t.Fatalf("riding over both runners %v", riding)
	}
	// Cy rides a private room: in the total on the road, in no lobby.
	c3, _, _ := joinAs(t, ctx, ws(srvB), Hello{ID: "c1", Name: "Cy", Room: "private01"})
	defer c3.CloseNow()
	if n, l := dir.People(), dir.Lobbies(); n != 3 || len(l) != 1 || l[0].Riders != 2 {
		t.Fatalf("on the road %d, lobbies %+v", n, l)
	}
	// From another machine (here: loopback is trusted), the key decides.
	from := func(key string) *http.Request {
		r := httptest.NewRequest("GET", "/rt/v1/lobbies", nil)
		r.RemoteAddr = "10.0.0.5:4242"
		if key != "" {
			r.Header.Set(RunnerKeyHeader, key)
		}
		return r
	}
	if a.trusted(from("")) || a.trusted(from("wrong")) || !a.trusted(from("k3y")) {
		t.Fatal("another machine is trusted only with the runners' key")
	}
	if (&Hub{}).trusted(from("")) {
		t.Fatal("with no key set, another machine is never trusted")
	}
}

// A room made before anyone brought its ticket becomes the scheduled ride's when a ticket with it
// arrives; a guest's ticket doesn't hide a signed-in session on this machine's rooms.
func TestTicketsLateAndGuestTickets(t *testing.T) {
	keyed := auth.NewKeyed(bytes.Repeat([]byte{9}, 32))
	hub := NewHub(flatLoop, func(_ context.Context, token string) (string, string, bool) { return "u_cy", "Cy", token == "s_cy" }, false)
	hub.Tickets = &keyed
	srv := httptest.NewServer(hub)
	defer srv.Close()
	url := "ws" + strings.TrimPrefix(srv.URL, "http")
	ctx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
	defer cancel()
	exp := time.Now().Add(time.Minute).UnixMilli()
	c1, _, _ := joinAs(t, ctx, url, Hello{ID: "g1", Name: "Guest", Room: "eventroom1"})
	defer c1.CloseNow()
	event := &auth.TicketEvent{StartAt: time.Now().Add(time.Hour).UnixMilli(), Kind: "group", Together: true}
	c2, _, _ := joinAs(t, ctx, url, Hello{ID: "g2", Name: "Typed", Room: "eventroom1", Session: "s_cy", Ticket: keyed.Ticket(auth.RideTicket{Map: "loop", Room: "eventroom1", Event: event, Exp: exp})})
	defer c2.CloseNow()
	hub.mu.Lock()
	room := hub.rooms["loop~eventroom1"].room
	hub.mu.Unlock()
	room.mu.Lock()
	ev, together := room.event, room.together
	room.mu.Unlock()
	if ev == nil || ev.Kind != "group" || !together {
		t.Fatalf("the room didn't become the scheduled ride's: %+v together %v", ev, together)
	}
	if r := hub.Riding([]string{"u_cy"}); r["u_cy"].Room != "eventroom1" {
		t.Fatalf("Cy's session hidden by a guest ticket: %v", r)
	}
}
