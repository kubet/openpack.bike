package game

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"github.com/coder/websocket"
)

func TestAPhonePairsWithARideByItsCode(t *testing.T) {
	remotes := NewRemotes()
	srv := httptest.NewServer(remotes)
	defer srv.Close()
	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()
	dial := func() *websocket.Conn {
		c, _, err := websocket.Dial(ctx, "ws"+strings.TrimPrefix(srv.URL, "http"), nil)
		if err != nil {
			t.Fatal(err)
		}
		return c
	}
	read := func(c *websocket.Conn) map[string]any {
		_, data, err := c.Read(ctx)
		if err != nil {
			t.Fatal(err)
		}
		var m map[string]any
		json.Unmarshal(data, &m)
		return m
	}
	ride := dial()
	ride.Write(ctx, websocket.MessageText, []byte(`{"t":"host"}`))
	code := read(ride)["code"].(string)
	if len(code) != 8 {
		t.Fatalf("code %q", code)
	}
	wrong := dial()
	wrong.Write(ctx, websocket.MessageText, []byte(`{"t":"join","code":"NOPE1234"}`))
	if m := read(wrong); m["t"] != "err" {
		t.Fatalf("a wrong code joined: %v", m)
	}
	phone := dial()
	phone.Write(ctx, websocket.MessageText, []byte(`{"t":"join","code":"`+code+`"}`))
	if m := read(phone); m["t"] != "joined" {
		t.Fatalf("join: %v", m)
	}
	if m := read(ride); m["t"] != "phones" || m["count"].(float64) != 1 {
		t.Fatalf("ride heard %v", m)
	}
	ride.Write(ctx, websocket.MessageText, []byte(`{"t":"state","power":231}`))
	if m := read(phone); m["t"] != "state" || m["power"].(float64) != 231 {
		t.Fatalf("phone got %v", m)
	}
	phone.Write(ctx, websocket.MessageText, []byte(`{"t":"cmd","action":"shift-up"}`))
	if m := read(ride); m["t"] != "cmd" || m["action"] != "shift-up" {
		t.Fatalf("ride got %v", m)
	}
	ride.Close(websocket.StatusNormalClosure, "")
	if m := read(phone); m["t"] != "gone" {
		t.Fatalf("phone after the ride left: %v", m)
	}
}

// The game server on another container (production) reaches the phone link with the runners' key;
// a forwarded connection without it is turned away.
func TestThePhoneLinkTakesTheRunnersKey(t *testing.T) {
	remotes := NewRemotes()
	remotes.RunnerKey = "k3y"
	srv := httptest.NewServer(remotes)
	defer srv.Close()
	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()
	url := "ws" + strings.TrimPrefix(srv.URL, "http")
	forwarded := http.Header{"X-Forwarded-For": {"203.0.113.9"}}
	if c, res, err := websocket.Dial(ctx, url, &websocket.DialOptions{HTTPHeader: forwarded}); err == nil || res == nil || res.StatusCode != http.StatusForbidden {
		if c != nil {
			c.CloseNow()
		}
		t.Fatalf("forwarded without the key: %v", err)
	}
	keyed := http.Header{"X-Forwarded-For": {"203.0.113.9"}, RunnerKeyHeader: {"k3y"}}
	c, _, err := websocket.Dial(ctx, url, &websocket.DialOptions{HTTPHeader: keyed})
	if err != nil {
		t.Fatalf("with the key: %v", err)
	}
	c.CloseNow()
}
