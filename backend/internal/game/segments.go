package game

import "math"

// Timed segments (src/server/room.ts segmentProgress, line for line; the rule is
// src/shared/segments.ts): a person who rides a route's segment over its start and off over its end
// is timed on the room's clock, judged by the honest-numbers check as a race is, and sent the
// official time; a signed-in person's time goes to the boards (Hub.Efforts).

// segmentEdgeM: a segment is timed only when entered within this of its start and left within
// this past its end (m).
const segmentEdgeM = 15.0

// segmentRollInS: back in a room at speed (a reconnect, a deploy), a segment begun this soon after
// is untimed: the speed the rider brought (the client's word) carries them into it (s).
const segmentRollInS = 30

// segmentMaxS: the longest a segment is timed (s): longer (a rider stopped on it, left connected),
// it is ridden out untimed and its seconds let go (one kept a second). As segments.ts SEGMENT_MAX_S.
const segmentMaxS = 6 * 3600

// segmentKgSlack: a board counts a person at their week's weight (RaceKg, as a race does): ridden
// on some tick more than this lighter (kg) than the room moved them at, the time is theirs (their
// own record) but on no board. Stated 58 kg on an 80 kg account, a climb went 21 % faster,
// verified, and took the climber's jersey. In a race the room holds them at it: no lighter.
const segmentKgSlack = 1.0

// EnvSegment: a timed segment's span along the route (m); one over a loop's line runs from StartS
// round to EndS.
type EnvSegment struct {
	ID     string  `json:"id"`
	StartS float64 `json:"startS"`
	EndS   float64 `json:"endS"`
	// Kind: "sprint", "kom" (a climb) or another (mapFormat.ts); its leader's jersey (jerseys.go).
	Kind string `json:"kind,omitempty"`
}

// segmentEffort: the segment a person is on, entered at startTick; untimed when entered away from
// its start (partial); its seconds kept as a race entrant's.
type segmentEffort struct {
	id        string
	endS      float64
	startTick int64
	// lead: how long before startTick its start was crossed (s, within the tick).
	lead    float64
	partial bool
	// towed: pulled or held back by the keep-together group on some tick of it; lighter: ridden on
	// some tick more than segmentKgSlack under the week's weight. Timed, but on no board.
	towed, lighter bool
	runner         *raceRunner
}

// SegmentEffort: a timed effort as the boards keep it.
type SegmentEffort struct {
	Map, Segment, UserID, Name string
	Ms                         float64
	// Cat: "kb" on the keyboard, "" on a trainer or power meter.
	Cat, Verdict string
	At           int64
	// AvgW: the mean measured power (a trainer's, nil on the keyboard); DraftPct: the share of the
	// effort ridden in a draft (%).
	AvgW     *float64
	DraftPct *float64
	// Lighter: ridden lighter than the week's weight (segmentKgSlack): on no board.
	Lighter bool
}

// effortPower: an effort's mean measured power (none without a measured second) and its share
// ridden in a draft.
func effortPower(e *raceRunner) (*float64, *float64) {
	var avg *float64
	if e.Cat == "" {
		sum, n := 0.0, 0
		for _, s := range e.samples {
			if s.P != nil {
				sum += *s.P
				n++
			}
		}
		if n > 0 {
			w := math.Round(sum/float64(n)*10) / 10
			avg = &w
		}
	}
	var draft *float64
	if e.ticks > 0 {
		d := math.Round(float64(e.draftTicks)/float64(e.ticks)*1000) / 10
		draft = &d
	}
	return avg, draft
}

// Board: the board an effort counts on ("trainer": a trainer's or power meter's, verified by the
// honest-numbers check; "kb": the keyboard category's), and whether it counts at all (flagged,
// estimated, or too little measured power: no).
func (e SegmentEffort) Board() (string, bool) {
	// The keyboard is for play: its times are on no board.
	if e.Cat == "kb" {
		return "kb", false
	}
	return "trainer", e.Verdict == "verified" && !e.Lighter
}

// onSegment: the station lies on the segment (one over a loop's line runs from StartS round to EndS).
func onSegment(seg EnvSegment, s float64) bool {
	if seg.StartS <= seg.EndS {
		return s >= seg.StartS && s <= seg.EndS
	}
	return s >= seg.StartS || s <= seg.EndS
}

// routeDelta: b − a along the route, the short way round a loop.
func routeDelta(b, a, length float64, closed bool) float64 {
	d := b - a
	if closed {
		if d > length/2 {
			d -= length
		}
		if d < -length/2 {
			d += length
		}
	}
	return d
}

func (r *Room) segmentProgress(now int64) {
	segments := r.env.Segments
	if len(segments) == 0 {
		return
	}
	length, closed := r.env.Length, r.closed()
	if !(length > 0) {
		length = 1
	}
	for _, x := range r.riders {
		if x.conn == nil {
			continue
		}
		// Each segment on its own, in the route's order: off one (over its end: timed), onto another.
		for i := range segments {
			seg := &segments[i]
			on, held := onSegment(*seg, x.S), x.segments[seg.ID]
			if held != nil && !on {
				delete(x.segments, seg.ID)
				pastEnd := routeDelta(x.S, held.endS, length, closed)
				if !held.partial && pastEnd >= 0 && pastEnd <= segmentEdgeM {
					e := held.runner
					r.judge(e, x)
					// Timed between its lines, each crossed within its tick (from the metres past it at this
					// speed, as a race's finish is): whole ticks put 18 of 20 riders 30 ms apart out of order.
					ms := math.Round((float64(r.tick-held.startTick)/TickRate + held.lead - math.Min(TickDT, pastEnd/math.Max(x.V, .1))) * 1000)
					// Towed on any tick of it, the group's pull is in the time: not one for the boards.
					towed := held.towed
					msg := map[string]any{"t": "segment", "id": held.id, "ms": ms, "verdict": e.Verdict}
					if e.Cat != "" {
						msg["cat"] = e.Cat
					}
					if e.Flag != "" {
						msg["flag"] = e.Flag
					}
					if towed {
						msg["towed"] = true
					}
					if held.lighter {
						msg["lighter"] = true
					}
					x.conn.Send(encode(msg))
					if r.Efforts != nil && x.UserID != "" && !towed {
						avg, draft := effortPower(e)
						r.Efforts(SegmentEffort{Map: r.env.Map, Segment: held.id, UserID: x.UserID, Name: x.Name, Ms: ms, Cat: e.Cat, Verdict: e.Verdict, At: now, AvgW: avg, DraftPct: draft, Lighter: held.lighter})
						r.jerseySoon()
					}
				}
			}
			if on && held == nil {
				runner := &raceRunner{ID: x.ID, Name: x.Name, segment: true}
				if x.TrainerPower == nil {
					runner.Cat = "kb"
				}
				if x.segments == nil {
					x.segments = map[string]*segmentEffort{}
				}
				into := routeDelta(x.S, seg.StartS, length, closed)
				effort := &segmentEffort{id: seg.ID, endS: seg.EndS, startTick: r.tick, partial: math.Abs(into) > segmentEdgeM || r.tick < x.rollInTick, runner: runner}
				if !effort.partial {
					effort.lead = math.Min(TickDT, math.Max(0, into)/math.Max(x.V, .1))
				}
				x.segments[seg.ID] = effort
			}
		}
		for i := range segments {
			if seg := x.segments[segments[i].ID]; seg != nil {
				if r.tick-seg.startTick > segmentMaxS*TickRate {
					seg.partial, seg.runner.samples = true, nil
					continue
				}
				if x.Tow != 0 {
					seg.towed = true
				}
				if x.RaceKg > r.bodyWeight(x)+segmentKgSlack {
					seg.lighter = true
				}
				r.sampleTick(seg.runner, x, now, seg.startTick, (r.tick-seg.startTick)%TickRate == 0)
			}
		}
	}
}

// placeOnSegments: a rider joining on a segment (a sprint starting on the line, a friend's wheel in
// one) rides it out untimed, as one entered part-way does: loading and a standing start aren't
// riding it.
func (r *Room) placeOnSegments(x *Rider) {
	for i := range r.env.Segments {
		seg := &r.env.Segments[i]
		if onSegment(*seg, x.S) {
			if x.segments == nil {
				x.segments = map[string]*segmentEffort{}
			}
			x.segments[seg.ID] = &segmentEffort{id: seg.ID, endS: seg.EndS, startTick: r.tick, partial: true, runner: &raceRunner{ID: x.ID, Name: x.Name, segment: true}}
		}
	}
}

// movedOnSegments: the server moved the rider (a race's grid, a development jump): the segments
// they were on are ridden out untimed, as one joined part-way is (the move isn't riding).
func movedOnSegments(x *Rider) {
	for _, seg := range x.segments {
		seg.partial = true
	}
}
