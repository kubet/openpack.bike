package game

import (
	"encoding/json"
	"fmt"
	"testing"
)

// An event's race: called ten minutes before its start with everyone there in it, a newcomer in
// the countdown joins it, nobody can start another, and it starts on time; done, its riders may
// race again.
func TestAnEventRaceIsCalledAndStartsOnTime(t *testing.T) {
	g := make([]float64, 256)
	clock := int64(1_800_000_000_000)
	start := clock + 11*60*1000
	room := NewRoom(Env{Map: "loop", Length: 3000, Closed: true, Grades: g, Headwinds: g, Private: true}, func() int64 { return clock }, false)
	room.event = &RoomEvent{Map: "loop", StartAt: start, Kind: "race", Distance: 6000}
	a, b := &recorder{}, &recorder{}
	if _, err := room.Join(a, JoinInfo{ID: "a", Name: "Ana", UserID: "u-ana"}); err != nil {
		t.Fatal(err)
	}
	step := func(ms int64) {
		for end := clock + ms; clock < end; clock += 50 {
			room.Step()
		}
	}
	lastRace := func(rec *recorder) map[string]any {
		for i := len(rec.got) - 1; i >= 0; i-- {
			if m, _ := rec.got[i].(map[string]any); m["t"] == "race" {
				race, _ := m["race"].(map[string]any)
				return race
			}
		}
		return nil
	}
	step(30 * 1000)
	if room.race != nil {
		t.Fatal("called eleven minutes early")
	}
	step(60 * 1000)
	race := lastRace(a)
	if race == nil || race["phase"] != "countdown" || race["event"] != true || int64(race["startAt"].(float64)) != start {
		t.Fatalf("ten minutes before: %v", race)
	}
	room.Handle("a", json.RawMessage(`{"t":"race","action":"start","distance":1000}`))
	if room.race.distance != 6000 {
		t.Fatal("someone started another race over the event's")
	}
	if _, err := room.Join(b, JoinInfo{ID: "b", Name: "Ben", UserID: "u-ben"}); err != nil {
		t.Fatal(err)
	}
	if len(room.race.entrants) != 2 {
		t.Fatalf("Ben arriving in the countdown isn't in: %d entrants", len(room.race.entrants))
	}
	// On their trainers for the start (the keyboard is out at the gun).
	room.Handle("a", json.RawMessage(`{"t":"input","pedal":0,"brake":0,"trainer":{"power":220,"cadence":90}}`))
	room.Handle("b", json.RawMessage(`{"t":"input","pedal":0,"brake":0,"trainer":{"power":220,"cadence":90}}`))
	step(start - clock - 50)
	if room.race.phase != "countdown" {
		t.Fatal("started early")
	}
	step(100)
	if room.race.phase != "racing" {
		t.Fatalf("not racing at the start: %s", room.race.phase)
	}
	// Its race over, its riders may race again (the room's Race again works there too).
	room.race.phase = "done"
	room.Handle("b", json.RawMessage(`{"t":"race","action":"start","distance":1000}`))
	if room.race.phase != "countdown" || room.race.distance != 1000 || room.race.event {
		t.Fatalf("no race again after the scheduled one: %+v", room.race)
	}
}

// Nobody there in time: an event's race isn't called five minutes after its start.
func TestALateEventRaceIsNotCalled(t *testing.T) {
	g := make([]float64, 256)
	clock := int64(1_800_000_000_000)
	room := NewRoom(Env{Map: "loop", Length: 3000, Closed: true, Grades: g, Headwinds: g, Private: true}, func() int64 { return clock }, false)
	room.event = &RoomEvent{Map: "loop", StartAt: clock - 6*60*1000, Kind: "race", Distance: 6000}
	room.Join(&recorder{}, JoinInfo{ID: "a", Name: "Ana", UserID: "u-ana"})
	for i := 0; i < 40; i++ {
		room.Step()
		clock += 50
	}
	if room.race != nil {
		t.Fatal("called after it was over")
	}
}

// Everyone leaves an event race's countdown (Ana drops and comes back): it is called again for
// whoever is there, not lost.
func TestAnEventRaceEmptiedInItsCountdownIsCalledAgain(t *testing.T) {
	g := make([]float64, 256)
	clock := int64(1_800_000_000_000)
	room := NewRoom(Env{Map: "loop", Length: 3000, Closed: true, Grades: g, Headwinds: g, Private: true}, func() int64 { return clock }, false)
	room.event = &RoomEvent{Map: "loop", StartAt: clock + 5*60*1000, Kind: "race", Distance: 6000}
	// With the hub's memory of called races too: one that never ran is let go of.
	var called calledRaces
	room.key, room.called = "loop~abcdefgh", &called
	room.Join(&recorder{}, JoinInfo{ID: "a", Name: "Ana", UserID: "u-ana"})
	room.Step()
	if room.race == nil {
		t.Fatal("not called")
	}
	room.Leave("a")
	if room.race != nil {
		t.Fatal("a race with nobody in it kept")
	}
	room.Join(&recorder{}, JoinInfo{ID: "a2", Name: "Ana", UserID: "u-ana"})
	clock += 50
	room.Step()
	if room.race == nil || len(room.race.entrants) != 1 || room.race.entrants[0].ID != "a2" || !room.race.event {
		t.Fatalf("not called again for Ana back: %+v", room.race)
	}
}

// A quick race's room (Bots): the pack races too, lined up behind the people; a person arriving
// in the countdown goes in ahead of the bots.
func TestAQuickRaceRoomRacesThePack(t *testing.T) {
	g := make([]float64, 256)
	clock := int64(1_800_000_000_000)
	room := NewRoom(Env{Map: "loop", Length: 3000, Closed: true, Grades: g, Headwinds: g, Private: true}, func() int64 { return clock }, true)
	room.event = &RoomEvent{Map: "loop", StartAt: clock + 40*1000, Kind: "race", Distance: 2000, Bots: true}
	room.Join(&recorder{}, JoinInfo{ID: "a", Name: "Ana", UserID: "u-ana"})
	room.Step()
	if room.race == nil || len(room.race.entrants) != 1+len(Pack) || room.race.entrants[0].ID != "a" || !room.race.entrants[1].Bot {
		t.Fatalf("called without the pack: %+v", room.race)
	}
	room.Join(&recorder{}, JoinInfo{ID: "b", Name: "Ben", UserID: "u-ben"})
	if len(room.race.entrants) != 2+len(Pack) || room.race.entrants[1].ID != "b" || !room.race.entrants[2].Bot {
		t.Fatalf("Ben isn't in ahead of the bots: %+v", room.race.entrants)
	}
	if v := room.raceViewOf(); !v.Event || !v.Quick {
		t.Fatalf("not shown as a quick race: %+v", v)
	}
	// Its race over, the room races again when someone asks (a scheduled ride's too, after its race).
	room.race.phase = "done"
	room.Handle("b", json.RawMessage(`{"t":"race","action":"start","distance":1000}`))
	if room.race.phase != "countdown" || room.race.event || room.race.distance != 1000 || room.race.entrants[0].ID != "b" {
		t.Fatalf("no race again: %+v", room.race)
	}
	room.Leave("a")
	room.Leave("b")
	if room.race != nil {
		t.Fatal("a race of bots alone kept")
	}
}

// A time-trial quick race room calls a time trial, and its Race again (the game sends tt) is one
// too; a race started without it is a bunch race.
func TestAQuickTimeTrialRoomCallsATimeTrial(t *testing.T) {
	g := make([]float64, 256)
	clock := int64(1_800_000_000_000)
	room := NewRoom(Env{Map: "loop", Length: 3000, Closed: true, Grades: g, Headwinds: g, Private: true}, func() int64 { return clock }, true)
	room.event = &RoomEvent{Map: "loop", StartAt: clock + 40*1000, Kind: "race", Distance: 2000, Bots: true, TT: true}
	room.Join(&recorder{}, JoinInfo{ID: "a", Name: "Ana", UserID: "u-ana"})
	room.Step()
	if v := room.raceViewOf(); v == nil || !v.TT || !v.Quick {
		t.Fatalf("not called as a time trial: %+v", v)
	}
	room.race.phase = "done"
	room.Handle("a", json.RawMessage(`{"t":"race","action":"start","distance":1000,"tt":true}`))
	if v := room.raceViewOf(); v.Phase != "countdown" || !v.TT {
		t.Fatalf("race again isn't a time trial: %+v", v)
	}
	room.race.phase = "done"
	room.Handle("a", json.RawMessage(`{"t":"race","action":"start","distance":1000}`))
	if v := room.raceViewOf(); v.Phase != "countdown" || v.TT {
		t.Fatalf("a bunch race called a time trial: %+v", v)
	}
}

// A race is for riders with an account: a guest isn't called into an event's race, can't start one
// or join one; at the gun anyone on the keyboard is out (it is for play), and a race left with no
// one on measured power is off.
func TestARaceIsForAccountsOnMeasuredPower(t *testing.T) {
	g := make([]float64, 256)
	clock := int64(1_800_000_000_000)
	room := NewRoom(Env{Map: "loop", Length: 3000, Closed: true, Grades: g, Headwinds: g, Private: true}, func() int64 { return clock }, false)
	room.event = &RoomEvent{Map: "loop", StartAt: clock + 5*60*1000, Kind: "race", Distance: 6000}
	room.Join(&recorder{}, JoinInfo{ID: "g", Name: "Guest"})
	room.Step()
	if room.race != nil {
		t.Fatalf("an event's race called for a guest: %+v", room.race)
	}
	room.event = nil
	room.Handle("g", json.RawMessage(`{"t":"race","action":"start","distance":1000}`))
	if room.race != nil {
		t.Fatal("a guest started a race")
	}
	room.Join(&recorder{}, JoinInfo{ID: "a", Name: "Ana", UserID: "u-ana"})
	room.Join(&recorder{}, JoinInfo{ID: "k", Name: "Kim", UserID: "u-kim"})
	room.Handle("a", json.RawMessage(`{"t":"input","pedal":0,"brake":0,"trainer":{"power":250,"cadence":90}}`))
	room.Handle("a", json.RawMessage(`{"t":"race","action":"start","distance":1000}`))
	room.Handle("g", json.RawMessage(`{"t":"race","action":"join"}`))
	room.Handle("k", json.RawMessage(`{"t":"race","action":"join"}`))
	if room.race == nil || len(room.race.entrants) != 2 || room.runnerAt("g") >= 0 {
		t.Fatalf("the countdown's entrants: %+v", room.race)
	}
	// Kim stays on the keyboard: out at the gun; Ana on her trainer races.
	room.Handle("k", json.RawMessage(`{"t":"input","pedal":1,"brake":0}`))
	for end := room.race.startAt + 100; clock < end; clock += 50 {
		room.Handle("a", json.RawMessage(`{"t":"input","pedal":0,"brake":0,"trainer":{"power":250,"cadence":90}}`))
		room.Step()
	}
	if room.race == nil || room.race.phase != "racing" || len(room.race.entrants) != 1 || room.race.entrants[0].ID != "a" {
		t.Fatalf("at the gun: %+v", room.race)
	}
	// Only the keyboard in a race: off at the gun.
	room.race = nil
	room.Handle("k", json.RawMessage(`{"t":"race","action":"start","distance":1000}`))
	for end := room.race.startAt + 100; clock < end; clock += 50 {
		room.Step()
	}
	if room.race != nil {
		t.Fatalf("a keyboard-only race ran: %+v", room.race)
	}
}

// A scheduled race is called once: a room made again for it (the first emptied and closed) before
// the start's last minutes are over doesn't call it a second time.
func TestAScheduledRaceIsCalledOnceAcrossRooms(t *testing.T) {
	var called calledRaces
	start := int64(1_750_000_600_000)
	for i, want := range []bool{true, false} {
		clock := start - 60_000
		room := NewRoom(Env{Map: "flat", Length: 4000, Closed: true, Grades: make([]float64, 256), Headwinds: make([]float64, 256)}, func() int64 { return clock }, false)
		room.event = &RoomEvent{Map: "flat", StartAt: start, Kind: "race", Distance: 2000}
		room.key, room.called = "flat~abcdefgh", &called
		if _, err := room.Join(nopConn{}, JoinInfo{ID: fmt.Sprintf("r%d", i), Name: "Ana", UserID: "u-ana"}); err != nil {
			t.Fatal(err)
		}
		room.Handle(fmt.Sprintf("r%d", i), []byte(`{"t":"input","pedal":0,"brake":0,"seq":1,"trainer":{"power":250,"cadence":90}}`))
		room.eventRace(clock)
		if got := room.race != nil; got != want {
			t.Fatalf("room %d: race called %v, want %v", i, got, want)
		}
	}
}

// A slower rider in a long race still finishes: the cut after the first person home is 3 minutes or
// half the winner's time (as the TypeScript room's race test).
func TestASlowerRiderInALongRaceFinishes(t *testing.T) {
	g := make([]float64, 256)
	clock := int64(1_800_000_000_000)
	room := NewRoom(Env{Map: "loop", Length: 1200, Closed: true, Grades: g, Headwinds: g, Private: true}, func() int64 { return clock }, false)
	light, heavy := 60.0, 80.0
	room.Join(&recorder{}, JoinInfo{ID: "a", Name: "Ana", UserID: "u-ana", WeightKg: &light})
	room.Join(&recorder{}, JoinInfo{ID: "b", Name: "Ben", UserID: "u-ben", WeightKg: &heavy})
	pedal := func() {
		room.Handle("a", json.RawMessage(`{"t":"input","pedal":0,"brake":0,"trainer":{"power":300,"cadence":90}}`))
		room.Handle("b", json.RawMessage(`{"t":"input","pedal":0,"brake":0,"trainer":{"power":160,"cadence":85}}`))
	}
	pedal()
	room.Handle("a", json.RawMessage(`{"t":"race","action":"start","distance":10000}`))
	room.Handle("b", json.RawMessage(`{"t":"race","action":"join"}`))
	for i := 0; i < 20*60*30 && (room.race == nil || room.race.phase != "done"); i++ {
		pedal()
		room.simulate()
		clock += 1000 / TickRate
	}
	if room.race == nil || room.race.phase != "done" {
		t.Fatalf("race not done: %+v", room.race)
	}
	a, b := room.race.entrants[room.runnerAt("a")], room.race.entrants[room.runnerAt("b")]
	if a.FinishMs == nil || b.FinishMs == nil || *b.FinishMs-*a.FinishMs <= 180_000 {
		t.Fatalf("finishes %v %v", a.FinishMs, b.FinishMs)
	}
}

// Alone in a quick race room, the rider leaves its race on purpose: it is off (not called again
// with them in it); they may start one when they like.
func TestALeftQuickRaceStaysOff(t *testing.T) {
	g := make([]float64, 256)
	clock := int64(1_800_000_000_000)
	room := NewRoom(Env{Map: "loop", Length: 3000, Closed: true, Grades: g, Headwinds: g, Private: true}, func() int64 { return clock }, true)
	room.event = &RoomEvent{Map: "loop", StartAt: clock + 40*1000, Kind: "race", Distance: 2000, Bots: true}
	room.Join(&recorder{}, JoinInfo{ID: "a", Name: "Ana", UserID: "u-ana"})
	room.Step()
	if room.race == nil || room.runnerAt("a") < 0 {
		t.Fatalf("not called with Ana: %+v", room.race)
	}
	room.Handle("a", json.RawMessage(`{"t":"race","action":"leave"}`))
	for i := 0; i < 40; i++ {
		clock += 50
		room.Step()
	}
	if room.race != nil {
		t.Fatalf("called again with Ana, who left it: %+v", room.race)
	}
	room.Handle("a", json.RawMessage(`{"t":"race","action":"start","distance":1000}`))
	if room.race == nil || room.race.phase != "countdown" || room.race.distance != 1000 {
		t.Fatalf("Ana can't start one of her own: %+v", room.race)
	}
}

// Every person in, the bots still out have 3 minutes, as a slower person would: a winner waited 48
// minutes for a bot (Caldera Rim, 3 laps), with no race again until it came in.
func TestARaceEndsThreeMinutesAfterItsLastPerson(t *testing.T) {
	g := make([]float64, 256)
	clock := int64(1_800_000_000_000)
	room := NewRoom(Env{Map: "loop", Length: 2000, Closed: true, Grades: g, Headwinds: g}, func() int64 { return clock }, true)
	room.Join(&recorder{}, JoinInfo{ID: "a", Name: "Ana", UserID: "u-ana", Pack: PackEasy})
	pedal := func() {
		room.Handle("a", json.RawMessage(`{"t":"input","pedal":0,"brake":0,"trainer":{"power":520,"cadence":95}}`))
	}
	pedal()
	room.Handle("a", json.RawMessage(`{"t":"race","action":"start","distance":10000}`))
	for i := 0; i < 20*60*40 && (room.race == nil || room.race.phase != "done"); i++ {
		pedal()
		room.simulate()
		clock += 1000 / TickRate
	}
	if room.race == nil || room.race.phase != "done" {
		t.Fatalf("race not done: %+v", room.race)
	}
	race, out := room.race, 0
	ana := race.entrants[room.runnerAt("a")]
	for _, e := range race.entrants {
		if e.Bot && e.FinishMs == nil {
			out++
		}
	}
	if ana.FinishMs == nil || out == 0 || race.doneAt-race.lastInAt < raceGraceMs || race.doneAt-race.lastInAt > raceGraceMs+100 {
		t.Fatalf("Ana in at %v, done %d ms after her, %d bots still out", ana.FinishMs, race.doneAt-race.lastInAt, out)
	}
}

// The only rider in a scheduled race's countdown leaves it on purpose: it isn't called again with
// them, but whoever comes later is in it (it was off for everyone after them); the rider who left
// it is back in with Join, and can't hold it off with a race of their own.
func TestALeftScheduledRaceIsCalledForWhoComesLater(t *testing.T) {
	g := make([]float64, 256)
	clock := int64(1_800_000_000_000)
	room := NewRoom(Env{Map: "loop", Length: 3000, Closed: true, Grades: g, Headwinds: g, Private: true}, func() int64 { return clock }, false)
	room.event = &RoomEvent{Map: "loop", StartAt: clock + 8*60*1000, Kind: "race", Distance: 6000}
	var called calledRaces
	room.key, room.called = "loop~abcdefgh", &called
	step := func(n int) {
		for i := 0; i < n; i++ {
			clock += 50
			room.Step()
		}
	}
	room.Join(&recorder{}, JoinInfo{ID: "a", Name: "Ana", UserID: "u-ana"})
	step(1)
	if room.race == nil || room.runnerAt("a") < 0 {
		t.Fatalf("not called with Ana: %+v", room.race)
	}
	room.Handle("a", json.RawMessage(`{"t":"race","action":"leave"}`))
	step(40)
	if room.race != nil {
		t.Fatalf("called again with Ana, who left it: %+v", room.race)
	}
	room.Join(&recorder{}, JoinInfo{ID: "b", Name: "Ben", UserID: "u-ben"})
	step(1)
	if room.race == nil || !room.race.event || room.race.distance != 6000 || len(room.race.entrants) != 1 || room.race.entrants[0].ID != "b" {
		t.Fatalf("not called for Ben, who came later: %+v", room.race)
	}
	room.Handle("a", json.RawMessage(`{"t":"race","action":"join"}`))
	if room.runnerAt("a") < 0 {
		t.Fatalf("Ana can't join it again: %+v", room.race.entrants)
	}
	room.Handle("a", json.RawMessage(`{"t":"race","action":"leave"}`))
	room.Handle("b", json.RawMessage(`{"t":"race","action":"leave"}`))
	step(40)
	if room.race != nil {
		t.Fatalf("called again with someone who left it: %+v", room.race)
	}
	// (Ana's Start would call it again with her: TestALoneRiderWhoLeftAScheduledRaceComesBack.)
	room.Join(&recorder{}, JoinInfo{ID: "c", Name: "Cid", UserID: "u-cid"})
	step(1)
	if room.race == nil || !room.race.event || len(room.race.entrants) != 1 || room.race.entrants[0].ID != "c" {
		t.Fatalf("not called for Cid, who came later: %+v", room.race)
	}
}

// Nobody raced a scheduled race (nobody came in time): past its late call the room is a room like
// any, and a rider may start one.
func TestARaceMayBeStartedAfterAScheduledRaceNobodyCameTo(t *testing.T) {
	g := make([]float64, 256)
	clock := int64(1_800_000_000_000)
	room := NewRoom(Env{Map: "loop", Length: 3000, Closed: true, Grades: g, Headwinds: g, Private: true}, func() int64 { return clock }, false)
	room.event = &RoomEvent{Map: "loop", StartAt: clock - 6*60*1000, Kind: "race", Distance: 6000}
	room.Join(&recorder{}, JoinInfo{ID: "a", Name: "Ana", UserID: "u-ana"})
	room.Step()
	room.Handle("a", json.RawMessage(`{"t":"race","action":"start","distance":1000}`))
	if room.race == nil || room.race.phase != "countdown" || room.race.distance != 1000 || room.race.event {
		t.Fatalf("Ana can't start a race: %+v", room.race)
	}
}

func TestALoneRiderWhoLeftAScheduledRaceComesBack(t *testing.T) {
	g := make([]float64, 256)
	clock := int64(1_800_000_000_000)
	room := NewRoom(Env{Map: "loop", Length: 3000, Closed: true, Grades: g, Headwinds: g, Private: true}, func() int64 { return clock }, false)
	room.event = &RoomEvent{Map: "loop", StartAt: clock + 8*60*1000, Kind: "race", Distance: 6000}
	var called calledRaces
	room.key, room.called = "loop~abcdefgh", &called
	step := func(n int) {
		for i := 0; i < n; i++ {
			clock += 50
			room.Step()
		}
	}
	room.Join(&recorder{}, JoinInfo{ID: "a", Name: "Ana", UserID: "u-ana"})
	step(1)
	room.Handle("a", json.RawMessage(`{"t":"race","action":"leave"}`))
	step(40)
	if room.race != nil {
		t.Fatalf("called again with Ana, who left it: %+v", room.race)
	}
	// Alone, she changes her mind: Join calls it again with her (there was no race to join).
	room.Handle("a", json.RawMessage(`{"t":"race","action":"join"}`))
	if room.race == nil || !room.race.event || room.race.distance != 6000 || room.runnerAt("a") < 0 {
		t.Fatalf("Ana's Join didn't bring the scheduled race back: %+v", room.race)
	}
	room.Handle("a", json.RawMessage(`{"t":"race","action":"leave"}`))
	step(40)
	// Start a race: the scheduled one, not a 100 km race of her own over it.
	room.Handle("a", json.RawMessage(`{"t":"race","action":"start","distance":100000}`))
	if room.race == nil || !room.race.event || room.race.distance != 6000 || room.runnerAt("a") < 0 {
		t.Fatalf("Ana's Start didn't bring the scheduled race back: %+v", room.race)
	}
	// Too late to be called (nobody raced it): Start is her own race again.
	room.Handle("a", json.RawMessage(`{"t":"race","action":"leave"}`))
	clock = room.event.StartAt + EventLateMs
	step(1)
	room.Handle("a", json.RawMessage(`{"t":"race","action":"start","distance":2000}`))
	if room.race == nil || room.race.event || room.race.distance != 2000 {
		t.Fatalf("after the call window, not her own race: %+v", room.race)
	}
}
