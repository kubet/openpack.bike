package game

import (
	"context"
	"crypto/subtle"
	"encoding/json"
	"log/slog"
	"net"
	"net/http"
	"sync"
	"sync/atomic"
	"time"
)

// Meter counts what a runner's rooms do: the time their ticks take (stepping the riders and
// queueing the snapshot) and the bytes written to riders. Read as rates by Load.
type Meter struct {
	busyNs, worstNs, sent atomic.Int64

	mu                sync.Mutex
	at                time.Time
	busy, sentBefore  int64
	cores, sentPerSec float64
	worst             time.Duration
}

func (m *Meter) tick(d time.Duration) {
	if m == nil {
		return
	}
	m.busyNs.Add(int64(d))
	for w := m.worstNs.Load(); int64(d) > w && !m.worstNs.CompareAndSwap(w, int64(d)); w = m.worstNs.Load() {
	}
}

func (m *Meter) wrote(n int) {
	if m != nil {
		m.sent.Add(int64(n))
	}
}

// rates over the time since they were last read (read again within a second, the same ones).
func (m *Meter) rates() (cores, sentPerSec float64, worst time.Duration) {
	m.mu.Lock()
	defer m.mu.Unlock()
	now, busy, sent := time.Now(), m.busyNs.Load(), m.sent.Load()
	if dt := now.Sub(m.at).Seconds(); !m.at.IsZero() && dt >= 1 {
		m.cores = float64(busy-m.busy) / 1e9 / dt
		m.sentPerSec = float64(sent-m.sentBefore) / dt
		m.worst = time.Duration(m.worstNs.Swap(0))
	}
	if m.at.IsZero() || now.Sub(m.at) >= time.Second {
		m.at, m.busy, m.sentBefore = now, busy, sent
	}
	return m.cores, m.sentPerSec, m.worst
}

// Load is what a runner holds now, and how hard its rooms work.
type Load struct {
	Rooms  int `json:"rooms"`
	People int `json:"people"`
	Bots   int `json:"bots"`
	// The runner's limits (0: none): people in all, and in one room.
	MaxPeople     int `json:"maxPeople"`
	MaxRoomPeople int `json:"maxRoomPeople"`
	// CPU cores the rooms' ticks keep busy, the bytes a second written to riders, and the longest
	// tick, since the last report.
	Cores       float64 `json:"cores"`
	SentMBps    float64 `json:"sentMBps"`
	WorstTickMs float64 `json:"worstTickMs"`
}

// Load reports the runner's rooms and their work.
func (h *Hub) Load() Load {
	h.mu.Lock()
	rooms := make([]*Room, 0, len(h.rooms))
	for _, e := range h.rooms {
		if e.room != nil {
			rooms = append(rooms, e.room)
		}
	}
	h.mu.Unlock()
	l := Load{Rooms: len(rooms), MaxPeople: h.MaxPeople, MaxRoomPeople: h.MaxRoomPeople}
	for _, r := range rooms {
		p, b := r.Counts()
		l.People += p
		l.Bots += b
	}
	cores, sent, worst := h.meter.rates()
	l.Cores, l.SentMBps, l.WorstTickMs = round2(cores), round2(sent/1e6), round2(float64(worst)/1e6)
	return l
}

func round2(v float64) float64 { return float64(int64(v*100+.5)) / 100 }

// LogLoad writes the rooms' load to the log every `every` while anyone rides (`docker logs` keeps
// the evening's history), as a warning when the runner is strained (loadStrained): what a busy night
// asked of the server, and when to add another.
func (h *Hub) LogLoad(ctx context.Context, every time.Duration) {
	t := time.NewTicker(every)
	defer t.Stop()
	for {
		select {
		case <-ctx.Done():
			return
		case <-t.C:
			l := h.Load()
			if l.People == 0 {
				continue
			}
			args := []any{"people", l.People, "rooms", l.Rooms, "bots", l.Bots, "cores", l.Cores, "sentMBps", l.SentMBps, "worstTickMs", l.WorstTickMs}
			if loadStrained(l) {
				slog.Warn("rooms strained", args...)
			} else {
				slog.Info("rooms", args...)
			}
		}
	}
}

// loadStrained: past 80 % of the people the runner takes, or a tick that took over half its time
// (the riders would see the room stutter well before it took all of it).
func loadStrained(l Load) bool {
	return l.MaxPeople > 0 && l.People*5 >= l.MaxPeople*4 || l.WorstTickMs > 1000.0/TickRate/2
}

// LoadHandler serves Load as JSON, to this machine and the holders of the runners' key (as the rooms are).
func (h *Hub) LoadHandler() http.Handler {
	return h.answer(func(*http.Request) any { return h.Load() })
}

// LobbiesHandler serves Lobbies, RidingHandler Riding (POST, a JSON list of account ids, 5000 at
// most): what a runner tells the API.
func (h *Hub) LobbiesHandler() http.Handler {
	return h.answer(func(*http.Request) any { return h.Lobbies() })
}
func (h *Hub) RidingHandler() http.Handler {
	return h.answer(func(r *http.Request) any {
		var ids []string
		if r.Method != http.MethodPost || json.NewDecoder(http.MaxBytesReader(nil, r.Body, 1<<20)).Decode(&ids) != nil || len(ids) > 5000 {
			return map[string]Where{}
		}
		return h.Riding(ids)
	})
}

func (h *Hub) answer(v func(*http.Request) any) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if !h.trusted(r) {
			http.Error(w, "forbidden", http.StatusForbidden)
			return
		}
		w.Header().Set("Content-Type", "application/json")
		json.NewEncoder(w).Encode(v(r))
	})
}

// RunnerKeyHeader carries the runners' key (OPENPACK_RUNNER_KEY) on calls between runners, game
// servers and the API.
const RunnerKeyHeader = "X-Openpack-Runner-Key"

// trusted: a connection from this machine the proxy didn't forward, or one with the runners' key.
func (h *Hub) trusted(r *http.Request) bool {
	if fromThisMachine(r) {
		return true
	}
	key := r.Header.Get(RunnerKeyHeader)
	return h.RunnerKey != "" && subtle.ConstantTimeCompare([]byte(key), []byte(h.RunnerKey)) == 1
}

// fromThisMachine: a loopback connection the proxy didn't forward.
func fromThisMachine(r *http.Request) bool {
	host, _, _ := net.SplitHostPort(r.RemoteAddr)
	ip := net.ParseIP(host)
	return ip != nil && ip.IsLoopback() && r.Header.Get("X-Forwarded-For") == ""
}
