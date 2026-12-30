package game

import (
	"context"
	"log/slog"
	"runtime/debug"
	"time"
)

// Segment jerseys: the day's fastest on a route's sprint wears the sprint jersey in its rooms, the
// day's fastest up its climb the climber's (a segment's official times on a trainer or power meter,
// the board's, over the last 24 hours: store.SegmentLeaders). Sprint first when a rider leads both.
// Rooms ask again every jerseyEvery, and soon after one of their riders sets a time.
const (
	jerseyEvery = 2 * time.Minute
	jerseyAfter = 3 * time.Second
)

// Leaders: a route's segments' leaders (segment id → account id) as the boards have them now.
type Leaders func(ctx context.Context, mapName string) (map[string]string, error)

// jerseyKinds: the segment kinds a jersey goes with, in the order a rider wears one.
var jerseyKinds = []string{"sprint", "kom"}

// jerseysOf: each leader's jersey (account id → kind) from the segments they lead.
func (r *Room) jerseysOf(leaders map[string]string) map[string]string {
	out := map[string]string{}
	for _, kind := range jerseyKinds {
		for _, seg := range r.env.Segments {
			if user := leaders[seg.ID]; seg.Kind == kind && user != "" && out[user] == "" {
				out[user] = kind
			}
		}
	}
	return out
}

// setJerseys: the room's jerseys now; anyone whose jersey changed is told to everyone. The room's
// first look says what was (quiet: no one won or lost anything just now); a jersey lost to someone
// faster on a segment its wearer led is beaten (else its time aged off the day's board). A rider
// who now leads a jersey's segment but wears the other (the sprint's comes first) is told so,
// alone (led): a sprint-jersey wearer who took the climb heard nothing.
func (r *Room) setJerseys(leaders map[string]string) {
	prev, first := r.leaders, !r.jerseysSeen
	r.leaders, r.jerseysSeen, r.jerseys = leaders, true, r.jerseysOf(leaders)
	for _, x := range r.riders {
		if x.conn == nil || x.UserID == "" {
			continue
		}
		if want := r.jerseys[x.UserID]; want != x.Jersey {
			msg := map[string]any{"t": "jersey", "id": x.ID, "jersey": nil}
			if want != "" {
				msg["jersey"] = want
			}
			if first {
				msg["quiet"] = true
			} else if x.Jersey != "" {
				for _, seg := range r.env.Segments {
					if now := leaders[seg.ID]; seg.Kind == x.Jersey && prev[seg.ID] == x.UserID && now != "" && now != x.UserID {
						msg["beaten"] = true
					}
				}
			}
			x.Jersey = want
			r.broadcast(encode(msg))
		}
		if !first {
			r.tellLed(x, prev, leaders)
		}
	}
}

// tellLed: the jersey kinds x newly leads a segment of but doesn't wear, told to x alone.
func (r *Room) tellLed(x *Rider, prev, leaders map[string]string) {
	wears := x.Jersey
	for _, kind := range jerseyKinds {
		if kind == wears {
			continue
		}
		for _, seg := range r.env.Segments {
			if seg.Kind == kind && leaders[seg.ID] == x.UserID && prev[seg.ID] != x.UserID {
				msg := map[string]any{"t": "jersey", "id": x.ID, "jersey": nil, "led": kind}
				if wears != "" {
					msg["jersey"] = wears
				}
				x.conn.Send(encode(msg))
				break
			}
		}
	}
}

// jerseySoon: one of the room's riders set a time; its jerseys are looked at again shortly.
func (r *Room) jerseySoon() {
	if r.jerseyDue == nil {
		return
	}
	select {
	case r.jerseyDue <- struct{}{}:
	default:
	}
}

// watchJerseys asks for the route's leaders now, every jerseyEvery and after a time is set, until
// the room stops (off the tick: the lookup is the store's or the API's).
func (r *Room) watchJerseys() {
	if r.Leaders == nil || !hasJerseySegment(r.env.Segments) {
		return
	}
	r.jerseyDue = make(chan struct{}, 1)
	go func() {
		// A look that panics is logged and the room rides on without new jerseys: no one recovers
		// this goroutine's panic, which took the process down (every room, the API), the room's lock
		// held.
		look := func() {
			defer func() {
				if v := recover(); v != nil {
					slog.Error("jerseys not looked up", "map", r.env.Map, "error", v, "stack", string(debug.Stack()))
				}
			}()
			ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
			defer cancel()
			leaders, err := r.Leaders(ctx, r.env.Map)
			if err != nil {
				return
			}
			r.mu.Lock()
			defer r.mu.Unlock()
			if !r.stopped {
				r.setJerseys(leaders)
			}
		}
		look()
		t := time.NewTicker(jerseyEvery)
		defer t.Stop()
		for {
			select {
			case <-r.stop:
				return
			case <-t.C:
				look()
			case <-r.jerseyDue:
				select {
				case <-r.stop:
					return
				case <-time.After(jerseyAfter):
				}
				look()
			}
		}
	}()
}

func hasJerseySegment(segs []EnvSegment) bool {
	for _, s := range segs {
		for _, k := range jerseyKinds {
			if s.Kind == k {
				return true
			}
		}
	}
	return false
}
