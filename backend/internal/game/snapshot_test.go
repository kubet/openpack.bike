package game

import (
	"fmt"
	"testing"
)

type discard struct{ bytes int }

func (d *discard) Send(msg []byte) { d.bytes += len(msg) }

// benchRoom is a room of n people riding a 10 km loop, spread over `spread` metres.
func benchRoom(b *testing.B, n int, spread float64) *Room {
	b.Helper()
	env := Env{Map: "bench", Length: 10000, Closed: true, Grades: make([]float64, 256), Headwinds: make([]float64, 256)}
	room := NewRoom(env, func() int64 { return 1_700_000_000_000 }, false)
	for i := 0; i < n; i++ {
		s := float64(i) * spread / float64(n)
		at := &At{S: &s}
		if _, err := room.Join(&discard{}, JoinInfo{ID: fmt.Sprintf("r%09d", i), Name: "Rider", At: at}); err != nil {
			b.Fatal(err)
		}
	}
	return room
}

// A tick's snapshots for rooms of 50: a bunch (all within reach) and riders spread over the loop.
func BenchmarkSnapshot(b *testing.B) {
	for _, c := range []struct {
		name   string
		spread float64
	}{{"bunch", 200}, {"spread", 10000}} {
		b.Run(c.name, func(b *testing.B) {
			room := benchRoom(b, 50, c.spread)
			b.ReportAllocs()
			for b.Loop() {
				room.tick++
				room.sendSnapshot()
			}
		})
	}
}
