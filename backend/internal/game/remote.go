package game

import (
	"context"
	"crypto/rand"
	"crypto/subtle"
	"encoding/json"
	"net"
	"net/http"
	"sync"
	"time"

	"github.com/coder/websocket"
)

// Remotes pairs a ride with phones: the ride's tab hosts under a short code, a phone that opens
// the code's page joins it; the ride's numbers go to the phones, the phones' buttons go to the ride.
// It is the second screen riders asked for without an app to install or a Wi-Fi to share (through
// the game server, reached from anywhere).
type Remotes struct {
	mu    sync.Mutex
	hosts map[string]*remoteHost
	// RunnerKey: the game server on another container (production) brings the runners' key, as it
	// does to the rooms; this machine's own connections need none.
	RunnerKey string
}

type remoteHost struct {
	out    *outbox
	phones map[*outbox]struct{}
}

func NewRemotes() *Remotes { return &Remotes{hosts: map[string]*remoteHost{}} }

// Codes: 8 characters from an alphabet without look-alikes (typed by hand when a camera can't scan).
const remoteAlphabet = "ABCDEFGHJKMNPQRSTUVWXYZ23456789"

func newRemoteCode() string {
	b := make([]byte, 8)
	rand.Read(b)
	for i := range b {
		b[i] = remoteAlphabet[int(b[i])%len(remoteAlphabet)]
	}
	return string(b)
}

// Hosts reports how many rides are hosting (tests, status).
func (m *Remotes) Hosts() int {
	m.mu.Lock()
	defer m.mu.Unlock()
	return len(m.hosts)
}

func (m *Remotes) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	host, _, _ := net.SplitHostPort(r.RemoteAddr)
	local := r.Header.Get("X-Forwarded-For") == "" && net.ParseIP(host) != nil && net.ParseIP(host).IsLoopback()
	keyed := m.RunnerKey != "" && subtle.ConstantTimeCompare([]byte(r.Header.Get(RunnerKeyHeader)), []byte(m.RunnerKey)) == 1
	if !local && !keyed {
		http.Error(w, "reached through the game server", http.StatusForbidden)
		return
	}
	rc := http.NewResponseController(w)
	rc.SetReadDeadline(time.Time{})
	rc.SetWriteDeadline(time.Time{})
	c, err := websocket.Accept(w, r, &websocket.AcceptOptions{CompressionMode: websocket.CompressionDisabled})
	if err != nil {
		return
	}
	defer c.CloseNow()
	c.SetReadLimit(8 << 10)
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	out := newOutbox(ctx, c, cancel, nil)
	defer out.close()

	first, cancelFirst := context.WithTimeout(ctx, 15*time.Second)
	_, data, err := c.Read(first)
	cancelFirst()
	if err != nil {
		return
	}
	var hello struct {
		T    string `json:"t"`
		Code string `json:"code"`
	}
	if json.Unmarshal(data, &hello) != nil {
		return
	}
	switch hello.T {
	case "host":
		m.host(ctx, c, out)
	case "join":
		m.join(ctx, c, out, hello.Code)
	}
}

func (m *Remotes) host(ctx context.Context, c *websocket.Conn, out *outbox) {
	h := &remoteHost{out: out, phones: map[*outbox]struct{}{}}
	m.mu.Lock()
	code := newRemoteCode()
	for m.hosts[code] != nil {
		code = newRemoteCode()
	}
	m.hosts[code] = h
	m.mu.Unlock()
	out.Send(encode(map[string]any{"t": "code", "code": code}))
	for {
		_, data, err := c.Read(ctx)
		if err != nil {
			break
		}
		// The ride's numbers, to every phone.
		m.mu.Lock()
		for p := range h.phones {
			p.Send(data)
		}
		m.mu.Unlock()
	}
	m.mu.Lock()
	delete(m.hosts, code)
	for p := range h.phones {
		p.Send(encode(map[string]string{"t": "gone"}))
	}
	m.mu.Unlock()
}

func (m *Remotes) join(ctx context.Context, c *websocket.Conn, out *outbox, code string) {
	m.mu.Lock()
	h := m.hosts[code]
	if h != nil {
		h.phones[out] = struct{}{}
		h.out.Send(encode(map[string]any{"t": "phones", "count": len(h.phones)}))
	}
	m.mu.Unlock()
	if h == nil {
		out.Send(encode(map[string]string{"t": "err", "msg": "No ride is showing that code. Check it on the ride's screen."}))
		return
	}
	out.Send(encode(map[string]string{"t": "joined"}))
	for {
		_, data, err := c.Read(ctx)
		if err != nil {
			break
		}
		// A button press, to the ride (only commands pass).
		var cmd struct {
			T      string `json:"t"`
			Action string `json:"action"`
		}
		if json.Unmarshal(data, &cmd) == nil && cmd.T == "cmd" && len(cmd.Action) <= 32 {
			h.out.Send(encode(map[string]string{"t": "cmd", "action": cmd.Action}))
		}
	}
	m.mu.Lock()
	delete(h.phones, out)
	if m.hosts[code] == h {
		h.out.Send(encode(map[string]any{"t": "phones", "count": len(h.phones)}))
	}
	m.mu.Unlock()
}
