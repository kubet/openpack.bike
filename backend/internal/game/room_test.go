package game

import (
	"compress/gzip"
	"encoding/binary"
	"encoding/json"
	"fmt"
	"math"
	"os"
	"sort"
	"testing"
)

type traceEvent struct {
	Tick int        `json:"tick"`
	Kind string     `json:"kind"`
	ID   string     `json:"id"`
	Join *traceJoin `json:"join"`
	// A connection ending ("drop"): its rider.
	Rider string `json:"rider"`
	// The message as the game server forwards it (looks already normalized).
	Msg json.RawMessage `json:"msg"`
}

type traceJoin struct {
	Name           string          `json:"name"`
	Pack           PackLevel       `json:"pack"`
	WeightKg       *float64        `json:"weightKg"`
	FTP            *float64        `json:"ftp"`
	PacerWkg       *float64        `json:"pacerWkg"`
	At             *At             `json:"at"`
	Appearance     json.RawMessage `json:"appearance"`
	BikeAppearance json.RawMessage `json:"bikeAppearance"`
	// What the backend adds for a signed-in rider: their account, and their weight for races.
	UserID string  `json:"userId"`
	RaceKg float64 `json:"raceKg"`
	// A v2 client: binary snapshots.
	Binary bool `json:"binary"`
	// The client's seat key for the ride.
	Seat string `json:"seat"`
}

type trace struct {
	Name   string `json:"name"`
	Start  int64  `json:"start"`
	StepMs int64  `json:"stepMs"`
	Ticks  int    `json:"ticks"`
	// DevTools: the room took development tools (route jumps, power set by hand).
	DevTools bool             `json:"devTools"`
	Env      Env              `json:"env"`
	Events   []traceEvent     `json:"events"`
	Inbox    map[string][]any `json:"inbox"`
}

type recorder struct{ got []any }

func (r *recorder) Send(msg []byte) {
	if len(msg) > 0 && msg[0] != '{' {
		r.got = append(r.got, decodeBinarySnap(msg))
		return
	}
	var v any
	if err := json.Unmarshal(msg, &v); err != nil {
		panic(err)
	}
	r.got = append(r.got, v)
}

// decodeBinarySnap reads a binary snapshot as the trace records one (snapshotCodec.ts
// readSnapFrame, marked bin), numbers as JSON decodes them.
func decodeBinarySnap(b []byte) map[string]any {
	le := binary.LittleEndian
	count := int(le.Uint16(b[13:]))
	if b[0] != 1 || len(b) != snapHeadBytes+count*snapEntryBytes {
		panic("not a binary snapshot")
	}
	riders := []any{}
	for i := 0; i < count; i++ {
		e := b[snapHeadBytes+i*snapEntryBytes:]
		r := map[string]any{"slot": float64(le.Uint16(e)), "s": float64(le.Uint32(e[2:])) / 100, "v": float64(le.Uint16(e[6:])) / 100,
			"power": float64(le.Uint16(e[8:])), "lap": float64(le.Uint16(e[10:])), "draft": float64(le.Uint16(e[12:]))}
		if e[14] != snapNoCadence {
			r["cadence"] = float64(e[14])
		}
		if tow := float64(int16(le.Uint16(e[16:]))) / 10; tow != 0 {
			r["tow"] = tow
		}
		if e[15]&1 != 0 {
			r["celebrating"] = true
		}
		riders = append(riders, r)
	}
	return map[string]any{"t": "snap", "bin": true, "tick": float64(le.Uint32(b[1:])), "ts": math.Float64frombits(le.Uint64(b[5:])), "riders": riders}
}

func loadTraces(t *testing.T) []trace {
	f, err := os.Open("testdata/room-trace.json.gz")
	if err != nil {
		t.Fatal(err)
	}
	defer f.Close()
	z, err := gzip.NewReader(f)
	if err != nil {
		t.Fatal(err)
	}
	var out []trace
	if err := json.NewDecoder(z).Decode(&out); err != nil {
		t.Fatal(err)
	}
	return out
}

// TestRoomMatchesTheTypeScriptRoom replays the scripted rides the TypeScript room simulated and
// requires every message each person received (joins, welcomes, pack changes, pongs, 20 snapshots a
// second of every rider's position, speed, power and draft) to match.
func TestRoomMatchesTheTypeScriptRoom(t *testing.T) {
	for _, tr := range loadTraces(t) {
		t.Run(tr.Name, func(t *testing.T) {
			clock := tr.Start
			room := NewRoom(tr.Env, func() int64 { return clock }, true)
			room.DevTools = tr.DevTools
			conns := map[string]*recorder{}
			ev := 0
			for tick := 0; tick < tr.Ticks; tick++ {
				for ; ev < len(tr.Events) && tr.Events[ev].Tick == tick; ev++ {
					e := tr.Events[ev]
					switch e.Kind {
					case "join":
						conns[e.ID] = &recorder{}
						j := e.Join
						if _, err := room.Join(conns[e.ID], JoinInfo{ID: e.ID, Name: j.Name, UserID: j.UserID, Pack: j.Pack, WeightKg: j.WeightKg, FTP: j.FTP, PacerWkg: j.PacerWkg, At: j.At, Appearance: j.Appearance, BikeAppearance: j.BikeAppearance, RaceKg: j.RaceKg, Binary: j.Binary, Seat: j.Seat}); err != nil {
							t.Fatal(err)
						}
					case "msg":
						room.Handle(e.ID, e.Msg)
					case "leave":
						room.Leave(e.ID)
					case "drop":
						room.LeaveConn(e.Rider, conns[e.ID])
					}
				}
				room.Step()
				clock += tr.StepMs
			}
			ids := make([]string, 0, len(tr.Inbox))
			for id := range tr.Inbox {
				ids = append(ids, id)
			}
			sort.Strings(ids)
			for _, id := range ids {
				want, got := tr.Inbox[id], conns[id].got
				if len(got) != len(want) {
					t.Errorf("%s received %d messages, the TypeScript room sent %d", id, len(got), len(want))
				}
				for i := 0; i < len(want) && i < len(got); i++ {
					if diff := compare(want[i], got[i], ""); diff != "" {
						t.Fatalf("%s message %d (%v): %s", id, i, kind(want[i]), diff)
					}
				}
			}
		})
	}
}

func kind(m any) any {
	if o, ok := m.(map[string]any); ok {
		return o["t"]
	}
	return m
}

// compare reports the first difference between the TypeScript room's message and ours. Numbers
// agree to 1e-9 relative: the ports compute the same operations in the same order, and only sin
// and exp may differ in the last bit between V8 and Go.
func compare(want, got any, path string) string {
	switch w := want.(type) {
	case map[string]any:
		g, ok := got.(map[string]any)
		if !ok {
			return fmt.Sprintf("%s: want object, got %v", path, got)
		}
		for k, wv := range w {
			gv, present := g[k]
			if !present {
				return fmt.Sprintf("%s.%s missing", path, k)
			}
			if d := compare(wv, gv, path+"."+k); d != "" {
				return d
			}
		}
		for k := range g {
			if _, present := w[k]; !present {
				return fmt.Sprintf("%s.%s unexpected (%v)", path, k, g[k])
			}
		}
	case []any:
		g, ok := got.([]any)
		if !ok || len(g) != len(w) {
			return fmt.Sprintf("%s: want %d items, got %v", path, len(w), got)
		}
		for i := range w {
			if d := compare(w[i], g[i], fmt.Sprintf("%s[%d]", path, i)); d != "" {
				return d
			}
		}
	case float64:
		g, ok := got.(float64)
		if !ok || math.Abs(w-g) > 1e-9*math.Max(1, math.Max(math.Abs(w), math.Abs(g))) {
			return fmt.Sprintf("%s: want %v, got %v", path, w, got)
		}
	default:
		if want != got {
			return fmt.Sprintf("%s: want %v, got %v", path, want, got)
		}
	}
	return ""
}

// A connection that took a rider over (the same seat) is theirs: the old one's messages and its end
// change nothing.
func TestASeatTakesItsRiderOver(t *testing.T) {
	g := make([]float64, 256)
	clock := int64(1_800_000_000_000)
	room := NewRoom(Env{Map: "loop", Length: 3000, Closed: true, Grades: g, Headwinds: g}, func() int64 { return clock }, false)
	old, fresh := &recorder{}, &recorder{}
	a, _ := room.Join(old, JoinInfo{ID: "a1", Name: "Ana", Seat: "seat-ana-0123456789"})
	b, err := room.Join(fresh, JoinInfo{ID: "a2", Name: "Ana", Seat: "seat-ana-0123456789"})
	if err != nil || b != a || len(room.riders) != 1 {
		t.Fatalf("not taken over: %v %d riders", err, len(room.riders))
	}
	room.HandleFrom("a1", old, json.RawMessage(`{"t":"input","pedal":1,"brake":0}`))
	if a.Pedal != 0 {
		t.Fatal("the old connection still rides")
	}
	room.HandleFrom("a1", fresh, json.RawMessage(`{"t":"input","pedal":1,"brake":0}`))
	if a.Pedal != 1 {
		t.Fatal("the new connection doesn't ride")
	}
	if n := room.LeaveConn("a1", old); n != 1 {
		t.Fatalf("the old connection's end took the rider: %d left", n)
	}
	if n := room.LeaveConn("a1", fresh); n != 0 {
		t.Fatalf("the rider's own connection ending: %d left", n)
	}
}

// A pace partner rides up to 8 W/kg (a workout's hardest targets, chased without a trainer), as the
// TypeScript protocol's pacerWkg.
func TestAPacePartnerRidesUpToEightWattsAKilo(t *testing.T) {
	for _, c := range []struct{ in, want float64 }{{7, 7}, {9, 8}, {0.5, 1}, {4.26, 4.3}} {
		v := c.in
		if got := PacerWkg(&v); got != c.want {
			t.Fatalf("PacerWkg(%v) = %v, want %v", c.in, got, c.want)
		}
	}
}
