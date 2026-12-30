package game

import "math"

// RoomEvent is the scheduled ride a private room belongs to (store.Event): a race is called
// EventCallMs before StartAt and starts on time, everyone there in it and everyone arriving in the
// countdown too; a group ride keeps everyone together (Together).
type RoomEvent struct {
	Map      string
	StartAt  int64
	Kind     string // "race" or "group"
	Distance float64
	Together bool
	// Bots: the pack races too, lined up behind the people (a quick race's room); TT: its race is a
	// time trial.
	Bots, TT bool
}

const (
	// EventCallMs: an event's race is called (its countdown begins) this long before its start;
	// EventLateMs: and is not called any more this long after it (nobody came in time).
	EventCallMs = 10 * 60 * 1000
	EventLateMs = 5 * 60 * 1000
)

// eventRace calls an event's race, once, when its time comes and someone is there to ride it.
func (r *Room) eventRace(now int64) {
	ev := r.event
	if ev == nil || ev.Kind != "race" || r.eventCalled || now < ev.StartAt-EventCallMs || now >= ev.StartAt+EventLateMs || (r.race != nil && r.race.phase != "done") {
		return
	}
	var first *Rider
	entrants := []*raceRunner{}
	for _, x := range r.riders {
		if x.conn != nil && mayEnter(x) && !r.eventOut[x.UserID] {
			if first == nil {
				first = x
			}
			entrants = append(entrants, runner(x))
		}
	}
	if first == nil {
		return
	}
	if ev.Bots {
		for _, x := range r.riders {
			if x.pack != nil {
				entrants = append(entrants, runner(x))
			}
		}
	}
	distance := jsRound(math.Max(raceMinM, math.Min(raceMaxM, ev.Distance)))
	if !r.closed() {
		distance = math.Min(distance, math.Floor(r.env.Length-first.S)-10)
	}
	if distance < raceMinM {
		return
	}
	r.eventCalled = true
	// Called once per scheduled race, whatever room it was called in (a quick race's room calls
	// again on purpose: Race again).
	if !ev.Bots && r.called != nil && !r.called.once(r.key, ev.StartAt) {
		return
	}
	r.raceSeq++
	// Called late (nobody there earlier): still a countdown to line up in.
	startAt := max(ev.StartAt, now+raceCountdownMs)
	r.race = &raceState{id: r.raceSeq, phase: "countdown", distance: distance, startAt: startAt, startS: first.S, entrants: entrants, event: true, quick: ev.Bots, tt: ev.TT}
	r.announceRace()
}

// attachEvent makes a room made before anyone brought its scheduled ride (a first rider without a
// ticket) that ride's room.
func (r *Room) attachEvent(ev *RoomEvent) {
	r.mu.Lock()
	defer r.mu.Unlock()
	if r.event != nil || ev == nil {
		return
	}
	r.event = ev
	if ev.Kind == "group" && ev.Together {
		r.together = true
	}
}

// joinEventRace puts a person arriving in an event race's countdown in it, ahead of the bots.
func (r *Room) joinEventRace(x *Rider) {
	if r.event == nil || r.race == nil || !r.race.event || r.race.phase != "countdown" || r.runnerAt(x.ID) >= 0 || !mayEnter(x) || r.eventOut[x.UserID] {
		return
	}
	at := len(r.race.entrants)
	for i, e := range r.race.entrants {
		if e.Bot {
			at = i
			break
		}
	}
	r.race.entrants = append(r.race.entrants[:at], append([]*raceRunner{runner(x)}, r.race.entrants[at:]...)...)
	r.announceRace()
}
