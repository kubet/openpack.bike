package game

import (
	"context"
	"fmt"
	"testing"
)

// A catalog route ridden whole on measured power by a signed-in person is theirs: a full lap from
// the line is, the keyboard's isn't, a guest's isn't, anyone's own route isn't, and a lap begun
// past half way (a jump) isn't either.
func TestARouteRiddenWholeOnMeasuredPowerIsABadge(t *testing.T) {
	flat := make([]float64, 256)
	catalog := &EnvCatalog{Climb: 12}
	for _, tc := range []struct {
		name, user string
		catalog    *EnvCatalog
		from       float64
		keyboard   bool
		estimated  bool
		want       int
	}{
		{"a lap from the line", "u-ana", catalog, 0, false, false, 1},
		{"on the keyboard", "u-ana", catalog, 0, true, false, 0},
		// A basic trainer's power, estimated from wheel speed, isn't measured power.
		{"on estimated power", "u-ana", catalog, 0, false, true, 0},
		{"a guest", "", catalog, 0, false, false, 0},
		{"their own route", "u-ana", nil, 0, false, false, 0},
		{"joined past half way", "u-ana", catalog, 1100, false, false, 0},
	} {
		clock := int64(1_750_000_000_000)
		room := NewRoom(Env{Map: "crit", Length: 2000, Closed: true, Grades: flat, Headwinds: flat, Catalog: tc.catalog}, func() int64 { return clock }, false)
		var got []RouteDone
		room.Routes = func(d RouteDone) { got = append(got, d) }
		start, lap := tc.from, 0.0
		x, err := room.Join(nopConn{}, JoinInfo{ID: "ana", Name: "Ana", UserID: tc.user, At: &At{S: &start, Lap: &lap}})
		if err != nil {
			t.Fatal(err)
		}
		for i := 0; i < 20000 && x.Lap < 1; i++ {
			msg := fmt.Sprintf(`{"t":"input","pedal":0,"brake":0,"seq":%d,"trainer":{"power":%d,"cadence":90}}`, i, 300+i%7)
			if tc.keyboard {
				msg = fmt.Sprintf(`{"t":"input","pedal":1,"brake":0,"seq":%d}`, i)
			} else if tc.estimated {
				msg = fmt.Sprintf(`{"t":"input","pedal":0,"brake":0,"seq":%d,"trainer":{"power":%d,"cadence":90,"est":1}}`, i, 300+i%7)
			}
			room.Handle("ana", []byte(msg))
			room.simulate()
			clock += 1000 / TickRate
		}
		if x.Lap < 1 {
			t.Fatalf("%s: never crossed the line (s %.0f)", tc.name, x.S)
		}
		if len(got) != tc.want {
			t.Fatalf("%s: %d routes done, want %d", tc.name, len(got), tc.want)
		}
		if tc.want == 1 && (got[0].Map != "crit" || got[0].UserID != "u-ana" || got[0].LengthM != 2000 || got[0].ClimbM != 12 || got[0].At != clock-1000/TickRate) {
			t.Fatalf("%s: %+v", tc.name, got[0])
		}
	}
}

// A point-to-point route is done at its finish, once.
func TestAPointToPointRouteIsDoneAtItsFinish(t *testing.T) {
	flat := make([]float64, 256)
	clock := int64(1_750_000_000_000)
	room := NewRoom(Env{Map: "tt", Length: 1500, Closed: false, Grades: flat, Headwinds: flat, Catalog: &EnvCatalog{}}, func() int64 { return clock }, false)
	var got []RouteDone
	room.Routes = func(d RouteDone) { got = append(got, d) }
	start := 0.0
	x, err := room.Join(nopConn{}, JoinInfo{ID: "ana", Name: "Ana", UserID: "u-ana", At: &At{S: &start}})
	if err != nil {
		t.Fatal(err)
	}
	for i := 0; i < 20000 && len(got) == 0; i++ {
		room.Handle("ana", []byte(fmt.Sprintf(`{"t":"input","pedal":0,"brake":0,"seq":%d,"trainer":{"power":300,"cadence":90}}`, i)))
		room.simulate()
		clock += 1000 / TickRate
	}
	for i := 0; i < 200; i++ {
		room.Handle("ana", []byte(fmt.Sprintf(`{"t":"input","pedal":0,"brake":0,"seq":%d,"trainer":{"power":300,"cadence":90}}`, 20000+i)))
		room.simulate()
	}
	if len(got) != 1 || x.S != 1500 {
		t.Fatalf("%d routes done at s %.0f, want 1 at the finish", len(got), x.S)
	}
}

// A dropped connection at 1,800 m of a 2 km lap (a Wi-Fi blip, a deploy): back on the same seat, the
// rider rides on with the metres they had (they lost the badge while the game showed it); someone
// else on that seat doesn't get them.
func TestARouteBadgeRidesOnThroughAReconnect(t *testing.T) {
	flat := make([]float64, 256)
	for _, tc := range []struct {
		name, back string
		want       int
	}{{"the same rider back", "u-ana", 1}, {"another account on the seat", "u-ben", 0}} {
		clock := int64(1_750_000_000_000)
		room := NewRoom(Env{Map: "crit", Length: 2000, Closed: true, Grades: flat, Headwinds: flat, Catalog: &EnvCatalog{}}, func() int64 { return clock }, false)
		var got []RouteDone
		room.Routes = func(d RouteDone) { got = append(got, d) }
		start, lap, seq := 0.0, 0.0, 0
		ride := func(id string, until func() bool) {
			for i := 0; i < 20000 && !until(); i++ {
				seq++
				room.Handle(id, []byte(fmt.Sprintf(`{"t":"input","pedal":0,"brake":0,"seq":%d,"trainer":{"power":300,"cadence":90}}`, seq)))
				room.simulate()
				clock += 1000 / TickRate
			}
		}
		x, err := room.Join(nopConn{}, JoinInfo{ID: "ana", Name: "Ana", UserID: "u-ana", Seat: "seat-1", At: &At{S: &start, Lap: &lap}})
		if err != nil {
			t.Fatal(err)
		}
		ride("ana", func() bool { return x.S >= 1800 })
		at := x.S
		room.LeaveConn("ana", nil)
		clock += 5000
		y, err := room.Join(nopConn{}, JoinInfo{ID: "ana2", Name: "Ana", UserID: tc.back, Seat: "seat-1", At: &At{S: &at, Lap: &lap}})
		if err != nil {
			t.Fatal(err)
		}
		ride("ana2", func() bool { return y.Lap >= 1 })
		if len(got) != tc.want {
			t.Fatalf("%s: %d routes done, want %d", tc.name, len(got), tc.want)
		}
	}
}

// Alone in a room, a dropped rider leaves it empty: it's retired a minute later (EmptyRoomAfter),
// and back after 90 s they ride in a new one (or on another shard). Their metres toward the line are
// the hub's, kept for every room of it: the badge the game showed is the account's too.
func TestARouteBadgeRidesOnIntoANewRoom(t *testing.T) {
	flat := make([]float64, 256)
	env := Env{Map: "crit", Length: 2000, Closed: true, Grades: flat, Headwinds: flat, Catalog: &EnvCatalog{}}
	hub := NewHub(func(context.Context, string) (Env, error) { return env, nil }, nil, false)
	made, err := hub.room(context.Background(), "crit", "crit", nil)
	if err != nil {
		t.Fatal(err)
	}
	made.Stop()
	if made.badgeSeats != &hub.badgeSeats {
		t.Fatal("the hub's room keeps seats of its own")
	}
	clock := int64(1_750_000_000_000)
	room := func() *Room {
		r := NewRoom(env, func() int64 { return clock }, false)
		r.badgeSeats = &hub.badgeSeats
		return r
	}
	first, second := room(), room()
	var got []RouteDone
	second.Routes = func(d RouteDone) { got = append(got, d) }
	start, lap, seq := 0.0, 0.0, 0
	ride := func(r *Room, id string, until func() bool) {
		for i := 0; i < 20000 && !until(); i++ {
			seq++
			r.Handle(id, []byte(fmt.Sprintf(`{"t":"input","pedal":0,"brake":0,"seq":%d,"trainer":{"power":300,"cadence":90}}`, seq)))
			r.simulate()
			clock += 1000 / TickRate
		}
	}
	x, _ := first.Join(nopConn{}, JoinInfo{ID: "ana", Name: "Ana", UserID: "u-ana", Seat: "seat-1", At: &At{S: &start, Lap: &lap}})
	ride(first, "ana", func() bool { return x.S >= 1800 })
	at := x.S
	first.LeaveConn("ana", nil)
	clock += 90_000
	y, err := second.Join(nopConn{}, JoinInfo{ID: "ana2", Name: "Ana", UserID: "u-ana", Seat: "seat-1", At: &At{S: &at, Lap: &lap}})
	if err != nil {
		t.Fatal(err)
	}
	ride(second, "ana2", func() bool { return y.Lap >= 1 })
	if len(got) != 1 {
		t.Fatalf("%d routes done in the new room, want 1", len(got))
	}
}

// A trainer giving no reading (its power signal gone) measures nothing: coasting a descent on it
// earns no badge (its metres counted as a measured 0 W). A power meter reading 0 W while the rider
// coasts is a measurement, and does.
func TestARouteBadgeNeedsAReading(t *testing.T) {
	down, still := make([]float64, 256), make([]float64, 256)
	for i := range down {
		down[i] = -0.06
	}
	for _, tc := range []struct {
		name, trainer string
		want          int
	}{{"0 W read all the way", `{"power":0,"cadence":0}`, 1}, {"no reading", `{"cadence":0}`, 0}} {
		clock := int64(1_750_000_000_000)
		room := NewRoom(Env{Map: "drop", Length: 2000, Closed: false, Grades: down, Headwinds: still, Catalog: &EnvCatalog{}}, func() int64 { return clock }, false)
		var got []RouteDone
		room.Routes = func(d RouteDone) { got = append(got, d) }
		start, lap := 0.0, 0.0
		x, err := room.Join(nopConn{}, JoinInfo{ID: "ana", Name: "Ana", UserID: "u-ana", At: &At{S: &start, Lap: &lap}})
		if err != nil {
			t.Fatal(err)
		}
		for i := 0; i < 20000 && x.Lap < 1; i++ {
			room.Handle("ana", []byte(fmt.Sprintf(`{"t":"input","pedal":0,"brake":0,"seq":%d,"trainer":%s}`, i, tc.trainer)))
			room.simulate()
			clock += 1000 / TickRate
		}
		if x.Lap < 1 {
			t.Fatalf("%s: never finished (s %.0f)", tc.name, x.S)
		}
		if len(got) != tc.want {
			t.Fatalf("%s: %d routes done, want %d", tc.name, len(got), tc.want)
		}
	}
}

// The rider hears the room count the route (routeBadge): the game shows the badge the account gets,
// not its own count of the metres. A keyboard lap is no badge, and nothing is said.
func TestTheRiderHearsTheRouteBadge(t *testing.T) {
	flat := make([]float64, 256)
	for _, keyboard := range []bool{false, true} {
		clock := int64(1_750_000_000_000)
		room := NewRoom(Env{Map: "crit", Length: 2000, Closed: true, Grades: flat, Headwinds: flat, Catalog: &EnvCatalog{}}, func() int64 { return clock }, false)
		room.Routes = func(RouteDone) {}
		conn := &recorder{}
		start, lap := 0.0, 0.0
		x, _ := room.Join(conn, JoinInfo{ID: "ana", Name: "Ana", UserID: "u-ana", At: &At{S: &start, Lap: &lap}})
		for i := 0; i < 20000 && x.Lap < 1; i++ {
			msg := fmt.Sprintf(`{"t":"input","pedal":0,"brake":0,"seq":%d,"trainer":{"power":300,"cadence":90}}`, i)
			if keyboard {
				msg = fmt.Sprintf(`{"t":"input","pedal":1,"brake":0,"seq":%d}`, i)
			}
			room.Handle("ana", []byte(msg))
			room.simulate()
			clock += 1000 / TickRate
		}
		heard := 0
		for _, m := range conn.got {
			if v, ok := m.(map[string]any); ok && v["t"] == "routeBadge" {
				heard++
			}
		}
		if want := map[bool]int{false: 1, true: 0}[keyboard]; heard != want {
			t.Fatalf("keyboard %v: heard %d route badges, want %d", keyboard, heard, want)
		}
	}
}

// A long day's lap may leave half a percent uncounted (past 50 km; 250 m below it, a tenth of a short
// loop): one 20 s dropout halfway round Tour of the Peaks (166,784 of 167,072 m measured) cost its
// badge after 5 h 33 of riding.
func TestALongRoutesBadgeTakesAShortDropout(t *testing.T) {
	g := make([]float64, 256)
	for _, tc := range []struct {
		length, ridden float64
		want           int
	}{{167_072, 166_784, 1}, {167_072, 166_200, 0}, {24_200, 23_900, 0}, {24_200, 23_960, 1}, {2000, 1810, 1}, {2000, 1790, 0}} {
		room := NewRoom(Env{Map: "tour", Length: tc.length, Closed: true, Grades: g, Headwinds: g, Catalog: &EnvCatalog{Climb: 2242}}, func() int64 { return 1_750_000_000_000 }, false)
		var got []RouteDone
		room.Routes = func(d RouteDone) { got = append(got, d) }
		x, err := room.Join(nopConn{}, JoinInfo{ID: "ana", Name: "Ana", UserID: "u-ana"})
		if err != nil {
			t.Fatal(err)
		}
		x.measuredM = x.measuredAt + tc.ridden
		room.lineCrossed(x)
		if len(got) != tc.want {
			t.Fatalf("%.0f of %.0f m measured: %d badges, want %d", tc.ridden, tc.length, len(got), tc.want)
		}
	}
}
