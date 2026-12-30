package game

import "math"

// Races (src/server/room.ts, line for line): a person with an account starts one over a distance; the
// room's other account holders may join in the countdown and the pack races too; at the start
// everyone on measured power (a trainer or power meter) lines up on one grid, and anyone on the
// keyboard is out (it is for play); finishes are timed, and each person's numbers judged by the
// honest-numbers check.

const (
	raceCountdownMs = 15_000
	raceMinM        = 500.0
	raceMaxM        = 100_000.0
	raceGridM       = 2.0
	raceGraceMs     = 180_000
	raceKeepMs      = 120_000
	raceMaxMs       = 4 * 3_600_000
	// raceSwitchGraceS: seconds on the other input than the category's before a time is flagged;
	// raceMinMeasuredS: seconds of measured power a race needs to judge.
	raceSwitchGraceS = 5
	raceMinMeasuredS = 10
)

// raceRunner is an entrant as the room keeps it.
type raceRunner struct {
	ID     string  `json:"id"`
	Name   string  `json:"name"`
	Bot    bool    `json:"bot,omitempty"`
	Cat    string  `json:"cat,omitempty"`
	Origin float64 `json:"origin"`
	Offset float64 `json:"offset"`
	// Kg: the weight the entrant races at, when the room holds them above their own (RaceKg).
	Kg        float64 `json:"kg,omitempty"`
	FinishMs  *int64  `json:"finishMs,omitempty"`
	Verdict   string  `json:"verdict,omitempty"`
	Flag      string  `json:"flag,omitempty"`
	samples   []EffortSample
	override  bool
	estimated bool
	// trainerS / keyboardS: seconds ridden on each kind of power, counted tick by tick; tick: this
	// second so far, every tick of it (a sample is the second's mean, not one tick of it).
	trainerS  float64
	keyboardS float64
	tick      raceSecond
	// ticks, draftTicks: the effort's ticks, and those ridden in a draft (a segment's solo share).
	ticks, draftTicks int
	// segment: a segment's effort, which has no switch grace (a race's racer on the keyboard rolls
	// through it, a segment's rider pedals on: any keyboard second is keyboard watts in the time).
	segment bool
}

// raceSecond: a race second's power (as reported) and cadence, summed over its ticks.
type raceSecond struct {
	power        float64
	powerTicks   int
	cadence      float64
	cadenceTicks int
}

// reportedMaxW: reported trainer watts are kept up to this for the honest-numbers check.
const reportedMaxW = 20000

type raceState struct {
	id, startTick int64
	phase, host   string
	// event: a scheduled ride's race (RoomEvent), called by the room, not a rider; quick: a quick
	// race room's (the pack in it); tt: a time trial, its racers drafting off no one.
	event, quick, tt bool
	distance, startS float64
	// lastInAt: when a person last crossed the line.
	startAt, firstFinishAt, lastInAt, doneAt int64
	entrants                                 []*raceRunner
}

type raceView struct {
	ID       int64         `json:"id"`
	Event    bool          `json:"event,omitempty"`
	Quick    bool          `json:"quick,omitempty"`
	Phase    string        `json:"phase"`
	Distance float64       `json:"distance"`
	TT       bool          `json:"tt,omitempty"`
	StartS   float64       `json:"startS"`
	Host     string        `json:"host"`
	StartAt  int64         `json:"startAt"`
	Entrants []*raceRunner `json:"entrants"`
}

func (r *Room) raceViewOf() *raceView {
	race := r.race
	if race == nil {
		return nil
	}
	return &raceView{ID: race.id, Event: race.event, Quick: race.quick, Phase: race.phase, Distance: race.distance, TT: race.tt, StartS: race.startS, Host: race.host, StartAt: race.startAt, Entrants: race.entrants}
}

func (r *Room) announceRace() {
	r.broadcast(encode(map[string]any{"t": "race", "race": r.raceViewOf()}))
}

func runner(x *Rider) *raceRunner {
	e := &raceRunner{ID: x.ID, Name: x.Name, Bot: x.conn == nil}
	if x.conn != nil && x.RaceKg > x.WeightKg {
		e.Kg = x.RaceKg
	}
	return e
}

// mayEnter: a race is for a person with an account (the backend's signed-in rider); the pack's bots race too.
func mayEnter(x *Rider) bool { return x.conn == nil || x.UserID != "" }

func (r *Room) runnerAt(id string) int {
	for i, e := range r.race.entrants {
		if e.ID == id {
			return i
		}
	}
	return -1
}

// raceMessage: start a race (none running), join it in the countdown, or leave it.
func (r *Room) raceMessage(x *Rider, m inbound) {
	race := r.race
	if !mayEnter(x) {
		return
	}
	// A rider who left a scheduled race asks to race again (Join, or Start: no race of theirs over
	// it): that race, called again with them while it still can be. Alone in it, they were held out
	// until its call window passed.
	if (m.Action == "join" || m.Action == "start") && r.eventOut[x.UserID] && (race == nil || race.phase == "done") {
		delete(r.eventOut, x.UserID)
		if r.eventRace(r.now()); r.race != race {
			return
		}
	}
	if m.Action == "start" {
		// An event's room races at the event's time, not when someone asks (a rider who left its race
		// too: one of their own, 100 km, kept it off for those who came); once its race is called, or
		// too late to be, its riders may race again (a quick race's room and a scheduled ride's alike).
		if (race != nil && race.phase != "done") || (r.event != nil && r.event.Kind == "race" && !r.eventCalled && r.now() < r.event.StartAt+EventLateMs) {
			return
		}
		if !finite(m.Distance) {
			return
		}
		distance := jsRound(math.Max(raceMinM, math.Min(raceMaxM, *m.Distance)))
		// A point-to-point route: no further than the road left.
		if !r.closed() {
			distance = math.Min(distance, math.Floor(r.env.Length-x.S)-10)
		}
		if distance < raceMinM {
			return
		}
		r.raceSeq++
		entrants := []*raceRunner{runner(x)}
		for _, b := range r.riders {
			if b.pack != nil {
				entrants = append(entrants, runner(b))
			}
		}
		r.race = &raceState{id: r.raceSeq, phase: "countdown", distance: distance, tt: m.TT != nil && *m.TT, host: x.ID, startAt: r.now() + raceCountdownMs, startS: x.S, entrants: entrants}
		r.announceRace()
		return
	}
	if race == nil {
		return
	}
	at := r.runnerAt(x.ID)
	switch {
	case m.Action == "join":
		if race.phase != "countdown" || at >= 0 {
			return
		}
		delete(r.eventOut, x.UserID)
		// People line up ahead of the bots.
		first := len(race.entrants)
		for i, e := range race.entrants {
			if e.Bot {
				first = i
				break
			}
		}
		race.entrants = append(race.entrants[:first], append([]*raceRunner{runner(x)}, race.entrants[first:]...)...)
		r.announceRace()
	case m.Action == "leave" && at >= 0:
		r.dropRunner(x.ID, true)
	}
}

// dropRunner: an entrant out (left the race on purpose, or the room); a finished result stays, and
// a race nobody is in any more is called off.
func (r *Room) dropRunner(id string, onPurpose bool) {
	race := r.race
	if race == nil {
		return
	}
	at := r.runnerAt(id)
	if at < 0 || race.entrants[at].FinishMs != nil {
		return
	}
	race.entrants = append(race.entrants[:at], race.entrants[at+1:]...)
	if _, x := r.find(id); onPurpose && race.event && !race.quick && x != nil {
		if r.eventOut == nil {
			r.eventOut = map[string]bool{}
		}
		r.eventOut[x.UserID] = true
	}
	people := false
	for _, e := range race.entrants {
		if !e.Bot {
			people = true
		}
	}
	if !people {
		r.race = nil
		// A scheduled ride's race nobody is left in (a rider who dropped and comes back, or the one
		// in it left it): called again when someone is there, while it still can be, never with a
		// rider who left it. A quick race's room's, left on purpose, stays off; they may start one
		// when they like.
		if race.event && race.phase == "countdown" && (!onPurpose || !race.quick) {
			r.eventCalled = false
			// It never ran: it may be called again, in this room or one made again for it.
			if r.called != nil && r.event != nil {
				r.called.release(r.key, r.event.StartAt)
			}
		}
	}
	r.announceRace()
	if r.race == nil && r.packDue {
		r.settlePack(nil)
	}
}

// raceStart: at the countdown's end everyone in lines up on one grid behind the starter's line.
func (r *Room) raceStart(now int64) {
	race := r.race
	if race == nil || race.phase != "countdown" || now < race.startAt {
		return
	}
	// Out at the gun: a person not on measured power (the keyboard is for play, a basic trainer's
	// wheel-speed estimate isn't a measurement, and a trainer giving no reading measures nothing;
	// power set by hand, a development server's tool, stays in to be flagged).
	kept := race.entrants[:0]
	for _, e := range race.entrants {
		if _, x := r.find(e.ID); e.Bot || (x != nil && (x.ReportedPower != nil && !x.Estimated || x.WattOverride != nil)) {
			kept = append(kept, e)
		}
	}
	race.entrants = kept
	people := false
	for _, e := range race.entrants {
		people = people || !e.Bot
	}
	// Nobody left to race: no race (a scheduled one is not called again: it was, and nobody could ride it).
	if !people {
		r.race = nil
		r.announceRace()
		if r.packDue {
			r.settlePack(nil)
		}
		return
	}
	race.phase = "racing"
	race.startTick = r.tick
	length, closed := r.env.Length, r.closed()
	if !(length > 0) {
		length = 1
	}
	for i, e := range race.entrants {
		_, x := r.find(e.ID)
		// A time trial starts side by side (no wheel to make the grid's metres back up on).
		slot := float64(i)
		if race.tt {
			slot = 0
		}
		back := race.startS - slot*raceGridM
		if closed {
			x.S = RouteStation(back, length, true)
		} else {
			x.S = math.Max(0, back)
		}
		x.V = 0
		movedOnSegments(x)
		e.Origin = x.S
		e.Offset = x.S - race.startS
		if closed {
			e.Origin = float64(x.Lap)*length + x.S
			e.Offset = 0 - slot*raceGridM
		}
	}
	r.announceRace()
}

// raceProgress, each tick: a second of each person's power, finishes, the end; a done race's
// results are cleared after a while.
func (r *Room) raceProgress(now int64) {
	race := r.race
	if race == nil {
		return
	}
	if race.phase == "done" {
		if now-race.doneAt >= raceKeepMs {
			r.race = nil
			r.announceRace()
		}
		return
	}
	if race.phase != "racing" {
		return
	}
	length, closed := r.env.Length, r.closed()
	if !(length > 0) {
		length = 1
	}
	second := (r.tick-race.startTick)%TickRate == 0
	changed := false
	for _, e := range race.entrants {
		_, x := r.find(e.ID)
		if x == nil || e.FinishMs != nil {
			continue
		}
		if !e.Bot {
			r.sampleTick(e, x, now, race.startTick, second)
		}
		laps := 0.0
		if closed {
			laps = float64(x.Lap) * length
		}
		if past := laps + x.S - e.Origin + e.Offset - race.distance; past >= 0 {
			// The line was crossed within this tick: timed where, from the metres past it at this
			// speed (a bunch sprint isn't decided by the tick's 50 ms, nor by who entered first).
			t := now - race.startAt - int64(math.Round(math.Min(TickDT, past/math.Max(x.V, .1))*1000))
			e.FinishMs = &t
			if !e.Bot {
				r.judge(e, x)
				if race.firstFinishAt == 0 {
					race.firstFinishAt = now
				}
				race.lastInAt = now
			}
			changed = true
		}
	}
	// Done when everyone is in (the bots too), or the others' time after the first person home is up:
	// 3 minutes, or half the winner's time in a longer race (a slower rider in a 20 km time trial
	// isn't cut off a few minutes behind). Every person in, the bots still out have 3 minutes after
	// the last (a winner waited 48 minutes for a bot, unable to race again).
	all, people := true, true
	for _, e := range race.entrants {
		if e.FinishMs == nil {
			all = false
			if !e.Bot {
				people = false
			}
		}
	}
	grace := max(int64(raceGraceMs), (race.firstFinishAt-race.startAt)/2)
	if all || (race.firstFinishAt != 0 && now-race.firstFinishAt >= grace) || (people && race.lastInAt != 0 && now-race.lastInAt >= raceGraceMs) || now-race.startAt >= raceMaxMs {
		race.phase = "done"
		race.doneAt = now
		changed = true
	}
	if changed {
		r.announceRace()
	}
	if race.phase == "done" && r.packDue {
		r.settlePack(nil)
	}
}

// sampleTick: a tick of a person's effort (a race, a segment) since startTick: its power (as
// reported) and cadence into this second, its kind of power into the seconds ridden on it; each
// second the sample is the second's mean.
func (r *Room) sampleTick(e *raceRunner, x *Rider, now, startTick int64, second bool) {
	e.ticks++
	if x.Draft > 0 {
		e.draftTicks++
	}
	if x.WattOverride != nil {
		e.override = true
	}
	if x.Estimated {
		e.estimated = true
	}
	stale := now-x.InputAt > staleInputMs
	// On a trainer, a second is the trainer's; its power only from a reading (none while the signal
	// is gone: no sample, not a measured 0 W).
	if x.TrainerPower != nil {
		if x.ReportedPower != nil {
			if !stale {
				e.tick.power += *x.ReportedPower
			}
			e.tick.powerTicks++
		}
		e.trainerS += 1.0 / TickRate
	} else if !stale && x.WattOverride == nil {
		e.keyboardS += 1.0 / TickRate
	}
	if x.Cadence != nil {
		e.tick.cadence += *x.Cadence
		e.tick.cadenceTicks++
	}
	if second {
		s := EffortSample{T: float64(r.tick-startTick) / TickRate * 1000}
		if e.tick.powerTicks > 0 {
			p := e.tick.power / float64(e.tick.powerTicks)
			s.P = &p
		}
		if e.tick.cadenceTicks > 0 {
			c := e.tick.cadence / float64(e.tick.cadenceTicks)
			s.C = &c
		}
		e.samples = append(e.samples, s)
		e.tick = raceSecond{}
	}
}

func (r *Room) judge(e *raceRunner, x *Rider) {
	if e.override {
		e.Verdict, e.Flag = "flagged", "Power was set by hand, not measured."
		return
	}
	// An estimate isn't a measurement: there is nothing to check it against.
	if e.estimated {
		e.Verdict = "estimated"
		return
	}
	switched, grace := e.keyboardS, float64(raceSwitchGraceS)
	if e.Cat == "kb" {
		switched = e.trainerS
	}
	if e.segment {
		grace = 0
	}
	if switched > grace {
		e.Verdict = "flagged"
		s := jsNumber(math.Max(1, jsRound(switched)))
		if e.Cat == "kb" {
			e.Flag = "Rode " + s + " s on a trainer in the keyboard category."
		} else {
			e.Flag = "Rode " + s + " s on the keyboard in the trainer category."
		}
		return
	}
	if e.Cat == "kb" {
		e.Verdict = "unmeasured"
		return
	}
	kg := x.WeightKg
	if e.Kg > 0 {
		kg = e.Kg
	}
	h := CheckEffort(e.samples, kg, false, raceMinMeasuredS)
	switch {
	case !h.Measured:
		e.Verdict = "unmeasured"
	case h.Verified:
		e.Verdict = "verified"
	default:
		e.Verdict, e.Flag = "flagged", h.Flags[0].Detail
	}
}

// racingBot: a bot still riding the race (it doesn't ease off for the people behind).
func (r *Room) racingBot(id string) bool {
	if r.race == nil || r.race.phase != "racing" {
		return false
	}
	for _, e := range r.race.entrants {
		if e.ID == id && e.Bot && e.FinishMs == nil {
			return true
		}
	}
	return false
}

// toLine: metres to the race's line for an entrant riding it (as raceProgress counts them).
func (r *Room) toLine(x *Rider) float64 {
	for _, e := range r.race.entrants {
		if e.ID == x.ID {
			laps := 0.0
			if r.closed() {
				laps = float64(x.Lap) * r.env.Length
			}
			return r.race.distance - (laps + x.S - e.Origin + e.Offset)
		}
	}
	return math.Inf(1)
}

// raceLive: a race counting down or under way.
func (r *Room) raceLive() bool {
	return r.race != nil && (r.race.phase == "countdown" || r.race.phase == "racing")
}

// racingUnfinished: the rider is in a race counting down or under way, not over its line yet.
func (r *Room) racingUnfinished(id string) bool {
	if !r.raceLive() {
		return false
	}
	at := r.runnerAt(id)
	return at >= 0 && r.race.entrants[at].FinishMs == nil
}

// rollsInRace: the rider is racing, under way and not over the line: gone to the keyboard, they roll
// (the switch grace spares the flag, not keyboard watts in a race on measured power).
func (r *Room) rollsInRace(x *Rider) bool {
	return r.race != nil && r.race.phase == "racing" && r.racingUnfinished(x.ID)
}

// racing: the rider is in a race counting down or under way.
func (r *Room) racing(id string) bool {
	if r.race == nil || (r.race.phase != "countdown" && r.race.phase != "racing") {
		return false
	}
	for _, e := range r.race.entrants {
		if e.ID == id {
			return true
		}
	}
	return false
}
