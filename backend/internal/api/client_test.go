package api

import (
	"net/http/httptest"
	"testing"
)

// The rider's address for rate limits: what our own proxy says, believed only where a rider can't
// reach (this machine; with TrustProxy, the private network the game server talks to us on).
func TestClientAddress(t *testing.T) {
	cases := []struct {
		name, peer, xff string
		trust           bool
		want            string
	}{
		{"direct, no proxy", "203.0.113.9:5000", "", false, "203.0.113.9"},
		{"a stranger can't name someone else", "203.0.113.9:5000", "198.51.100.1", true, "203.0.113.9"},
		{"the game server on this machine", "127.0.0.1:5000", "198.51.100.1", false, "198.51.100.1"},
		{"the game server in Docker, trusted", "172.20.0.3:5000", "198.51.100.1", true, "198.51.100.1"},
		{"the game server in Docker, not trusted", "172.20.0.3:5000", "198.51.100.1", false, "172.20.0.3"},
		{"the last hop counts", "10.0.0.2:5000", "1.2.3.4, 198.51.100.1", true, "198.51.100.1"},
	}
	for _, c := range cases {
		s := &Server{opt: Options{TrustProxy: c.trust}}
		r := httptest.NewRequest("GET", "/api/v1/session", nil)
		r.RemoteAddr = c.peer
		if c.xff != "" {
			r.Header.Set("X-Forwarded-For", c.xff)
		}
		if got := s.client(r); got != c.want {
			t.Errorf("%s: %s, want %s", c.name, got, c.want)
		}
	}
}
