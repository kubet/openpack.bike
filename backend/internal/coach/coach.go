// Package coach is the live ride coach (paid): from a ride's seconds as they come and what the
// rider's own rides say of them (their power model, how fast their W′ comes back), what to do now —
// ease, push, go, spin, get back on the wheel, mind the heart, eat — one word at a time, each with
// the number behind it. Code makes every number; a rule speaks only when its number says so.
//
// The rules and what they rest on:
//   - Pacing on a climb: the rider's Morton model (CP, W′, Pmax; analysis.FitModel) and Skiba's W′
//     balance at their own recovery rate. Above CP, W′ lasts W′bal/(P − CP) (the power-duration
//     hyperbola, Monod & Scherrer 1965); against the time to the top at that power, ease to what
//     holds there, or push to it when most of W′ is still unspent.
//   - Cadence: professionals climb at 70-80 rpm and ride the flat near 90 (Lucía et al. 2001);
//     grinding much below that at threshold puts the load on the muscles rather than the heart.
//     Smart and auto gears hold the cadence themselves: no cadence word there.
//   - Heart-rate drift: Friel's aerobic decoupling; past 5 % the same power costs clearly more
//     beats (fatigue, heat, too little to drink).
//   - Fuel: 30-60 g of carbohydrate an hour for 1-2.5 h of riding, up to 90 g beyond (Thomas, Erdman
//     & Burke 2016, the ACSM, AND and DC joint position).
//   - The wheel: in the draft a rider saves about a third of the power at 35-40 km/h.
package coach

import (
	"fmt"
	"math"

	"openpack/backend/internal/game"
)

// Rider is the legs the cues are worked out for: CP (W), W′ (J) and the sprint (W) of the
// rider's power model, the rate their W′ comes back at against Skiba's usual (1), and where the
// numbers are from: "model", or "ftp" (CP taken as the FTP, W′ 80 s of it, the sprint 3 × it).
type Rider struct {
	CP       float64
	WPrime   float64
	Pmax     float64
	Recovery float64
	From     string
	// Fade: how the rider's own best 20 minutes held once a ride's work passed AfterKJkg (kJ per kg
	// of the rider, WeightKg), as a share of their fresh best (analysis durability); none: fresh
	// legs all ride.
	Fade     []FadePoint
	WeightKg float64
	// Form: today's fitness, fatigue and form (CTL, ATL, TSB) from their rides; nil: not known.
	Form *Form
}

// Form is a rider's training load today (Your fitness: fitness CTL, fatigue ATL, form TSB); Today:
// they've ridden today already (the numbers are after it).
type Form struct {
	Fitness, Fatigue, Form float64
	Today                  bool
}

// Form past these is worth a word once a ride: deep fatigue (Coggan's high-risk zone, under −30)
// and fresh legs (over +15). In between, training as usual: nothing to say.
const (
	formTired = -30
	formFresh = 15
	formAtS   = 5 * 60 // said this far into a ride, once it is under way
)

// FadePoint is the rider's best 20 minutes after this much work (kJ/kg), as a share of fresh.
type FadePoint struct {
	AfterKJkg float64
	Share     float64
}

// fadeAt is the share of fresh CP after `kjkg` of work: the share of the last of the rider's points
// passed (points in order of work), 1 before the first. Only what their rides measured: nothing in
// between is guessed.
func fadeAt(points []FadePoint, kjkg float64) float64 {
	share := 1.0
	for _, p := range points {
		if kjkg < p.AfterKJkg {
			break
		}
		share = p.Share
	}
	return share
}

// FTPRider is a rider known by their FTP alone (as the game's climb cue and race plans have it).
func FTPRider(ftp float64) Rider {
	return Rider{CP: ftp, WPrime: 80 * ftp, Pmax: math.Max(3*ftp, 600), Recovery: 1, From: "ftp"}
}

// Second is a recorded second of the ride: when (s since the ride began: a gap is a pause), measured
// power (nil: none, the keyboard's), cadence (rpm) and heart rate (bpm), 0 when there was none, and
// speed (m/s).
type Second struct {
	T  float64  `json:"t"`
	P  *float64 `json:"p"`
	C  float64  `json:"c"`
	HR float64  `json:"hr"`
	V  float64  `json:"v"`
}

// Context is the ride around the rider now: the climb they are on (metres to its top and its grade
// ahead), the gap to the nearest rider ahead on the road (m; 0: none near) and who that is, how the trainer is
// controlled ("gears": smart or auto gears, which hold the cadence; "erg"; "route"; "off"), the
// rider and bike's mass (kg) and drag area (m²), and the rider's units ("metric", "imperial").
type Context struct {
	// Map: the route (the rider's times on its timed climbs are by route and segment).
	Map      string  `json:"map,omitempty"`
	Climb    *Climb  `json:"climb,omitempty"`
	WheelGap float64 `json:"wheelGap,omitempty"`
	WheelID  string  `json:"wheelId,omitempty"`
	Control  string  `json:"control"`
	MassKg   float64 `json:"massKg"`
	CdA      float64 `json:"cdA"`
	Units    string  `json:"units"`
	// Ahead: the road from the rider on (pace.go's states read it); Intent: the ride's, as the
	// rider chose it ("easy", "steady", "hard"; "" or "auto": steady, easy on a deeply tired day).
	Ahead  *Ahead `json:"ahead,omitempty"`
	Intent string `json:"intent,omitempty"`
}

// Climb is the climb under the rider: metres to its top, and its grade from here (a fraction).
type Climb struct {
	ToGo  float64 `json:"toGo"`
	Grade float64 `json:"grade"`
	// Segment: the timed climb (KOM segment) under the rider, when there is one; Into: how far
	// into it they are (m).
	Segment string  `json:"segment,omitempty"`
	Into    float64 `json:"into,omitempty"`
}

// Memory is the rider's own past on a timed climb (their trainer times there): their best and
// their last, how long (ms) and at what mean power (0: not known), how many days ago, and how many
// times.
type Memory struct {
	BestMs, BestW, LastMs, LastW float64
	BestDays, LastDays, Times    int
}

// Cue is one word for the rider: what to do (Big: short, it's set large across a phone), the number
// behind it (Small), its tone (easy, go, info: the game's colours), the words to speak, and the
// rule it came from.
type Cue struct {
	Kind  string `json:"kind"`
	Big   string `json:"big"`
	Small string `json:"small"`
	Tone  string `json:"tone"`
	Say   string `json:"say"`
}

// The quiet between cues (any, then each kind's own), in seconds of riding.
const (
	quietS = 40
	// A climb's memory: said this far into its timed climb at most (m), not within memoryGapS of
	// another word, and the next waits memoryHoldS after it.
	memoryIntoM = 150
	memoryGapS  = 10
	memoryHoldS = 10
	reserve     = 0.1 // of W′ kept back when pacing to a top
	recentKeep  = 120
)

var cooldownS = map[string]int{"form": 24 * 3600, "ease": 90, "empty": 120, "go": 60, "push": 150, "wheel": 60, "spin": 180, "drift": 20 * 60, "fuel": 30 * 60}

// Climb pacing speaks of tops 2 to pushTopMaxS away: past about 20 minutes "holds to the top" would
// lean on the model beyond what it holds (CP is held some 20-40 minutes, not an hour: Jones et al.
// 2010). Ease waits for the rider to be riding easeSlack over what holds (a power meter's few
// per cent aren't a reason to speak); spin on a climb of steepSpin or more waits for 55 rpm.
const (
	pushTopMaxS = 20 * 60
	easeSlack   = 1.05
	steepSpin   = .06
)

// Session is one ride's coach: the rider, W′ as it goes, the last two minutes, a minute-by-minute
// record of power and heart rate (for the drift), and when each kind of cue was last said.
type Session struct {
	rider    *Rider
	wbal     float64
	workJ    float64 // the ride's measured work so far (J)
	seconds  int
	recent   []Second
	minutes  []minute
	cur      minute
	said     map[string]int
	lastAny  int
	lastGap  float64
	lastWho  string  // the rider ahead the gap was to
	lastT    float64 // the last second's time (s), -1 before the first
	goSaid   bool    // "go now" said on this climb
	formSaid bool    // today's form said (once a ride)
	// The rider's past on the timed climbs met (nil: looked up, none), and those said this ride.
	memories map[string]*Memory
	memSaid  map[string]bool
	spinSaid bool // "spin" said on this climb
	pace     pace // the free ride's state (pace.go)
}

type minute struct{ p, hr, n float64 }

// NewSession starts a ride's coach; rider nil: no power model nor FTP, so no pacing words.
func NewSession(rider *Rider) *Session {
	s := &Session{rider: rider, said: map[string]int{}, lastAny: -quietS, lastT: -1}
	if rider != nil {
		s.wbal = rider.WPrime
	}
	return s
}

// legs is the rider as they are now: their CP held to their own fade once the ride's work passes
// what their rides measured (Fade), fresh before. Nil without a rider.
func (s *Session) legs() *Rider {
	r := s.rider
	if r == nil || len(r.Fade) == 0 || r.WeightKg <= 0 {
		return r
	}
	f := fadeAt(r.Fade, s.workJ/1000/r.WeightKg)
	if f >= 1 {
		return r
	}
	l := *r
	l.CP *= f
	return &l
}

// fadeNote says the fade a cue's watts carry, from the rider's own rides ("" while fresh).
func (s *Session) fadeNote() string {
	r := s.rider
	if r == nil || len(r.Fade) == 0 || r.WeightKg <= 0 {
		return ""
	}
	kjkg, at := s.workJ/1000/r.WeightKg, FadePoint{Share: 1}
	for _, p := range r.Fade {
		if kjkg >= p.AfterKJkg {
			at = p
		}
	}
	if at.Share > .98 {
		return ""
	}
	return fmt.Sprintf(" (after %d kJ/kg your rides hold %d %% of fresh)", int(at.AfterKJkg), int(math.Round(at.Share*100)))
}

// Remembers: the rider's past on this timed climb was looked up (Remember).
func (s *Session) Remembers(segment string) bool {
	_, ok := s.memories[segment]
	return ok
}

// Remember keeps the rider's past on a timed climb (nil: none) for the memory word.
func (s *Session) Remember(segment string, m *Memory) {
	if s.memories == nil {
		s.memories, s.memSaid = map[string]*Memory{}, map[string]bool{}
	}
	s.memories[segment] = m
}

// Seconds is how many of the ride's seconds the session has taken.
func (s *Session) Seconds() int { return s.seconds }

// Add takes the ride's next seconds.
func (s *Session) Add(seconds []Second) {
	for _, x := range seconds {
		s.seconds++
		if r := s.legs(); r != nil {
			// A pause (a gap in the seconds' times): W′ comes back over it as at rest.
			if gap := x.T - s.lastT; s.lastT >= 0 && gap > 2.5 {
				s.wbal = wbalStep(s.wbal, 0, gap-1, *r)
			}
			if x.P != nil {
				s.wbal = wbalStep(s.wbal, *x.P, 1, *r)
			}
		}
		if x.P != nil {
			s.workJ += *x.P
		}
		s.lastT = x.T
		s.recent = append(s.recent, x)
		if len(s.recent) > recentKeep {
			s.recent = s.recent[len(s.recent)-recentKeep:]
		}
		if x.P != nil && x.HR > 0 && x.V > 1 {
			s.cur.p += *x.P
			s.cur.hr += x.HR
			s.cur.n++
		}
		if s.seconds%60 == 0 {
			s.minutes = append(s.minutes, s.cur)
			s.cur = minute{}
		}
	}
}

// wbalStep is W′ after dt seconds at power p (Skiba's differential balance at the rider's rate).
func wbalStep(bal, p, dt float64, r Rider) float64 {
	if p > r.CP {
		return bal - (p-r.CP)*dt
	}
	rate := r.Recovery
	if rate <= 0 {
		rate = 1
	}
	return math.Min(r.WPrime, r.WPrime-(r.WPrime-bal)*math.Exp(-rate*(r.CP-p)*dt/r.WPrime))
}

// Next is what to say now, or nil: the first rule whose number calls for it, once the quiet since
// the last cue and that rule's own have passed.
func (s *Session) Next(ctx Context) *Cue {
	if !s.measured(30) {
		s.track(ctx)
		return nil
	}
	// At the foot of a timed climb, its memory (once): through the quiet (a word said just before
	// the foot would hold it past the foot), though not over a word just said, and holding the
	// pacing words that follow only memoryHoldS.
	if s.seconds-s.lastAny >= memoryGapS {
		if cue := s.memory(ctx); cue != nil {
			s.track(ctx)
			s.said[cue.Kind], s.lastAny = s.seconds, s.seconds-quietS+memoryHoldS
			return cue
		}
	}
	if s.seconds-s.lastAny < quietS {
		s.track(ctx)
		return nil
	}
	rules := []func(Context) *Cue{s.spin, s.drift, s.fuel}
	// W′ is the rider's own only from their model: one taken from an FTP (80 × FTP) is a guess, and
	// "Push: 270 W holds to the top" on a guess can send a rider over the edge (RideCue.tsx keeps
	// its own W′ cue to the model too). In ERG the trainer holds the watts: no "Go now" nor wheel to
	// chase, and the rest say what to set it to.
	// Deep fatigue (form under formTired): no urging to push or go; the form word says why.
	tired := s.rider != nil && s.rider.Form != nil && s.rider.Form.Form < formTired
	if s.rider != nil && s.rider.From != "ftp" {
		switch {
		// The free ride's state carries the pacing (pace.go): no ease, push or go words beside it.
		// (The wheel, only while the state isn't easing or recovering: "back on it" would be a push.)
		case statesOn(ctx) && (s.pace.kind == "easier" || s.pace.kind == "recover"):
			rules = append([]func(Context) *Cue{s.form}, rules...)
		case statesOn(ctx):
			rules = append([]func(Context) *Cue{s.form, s.wheel}, rules...)
		case ctx.Control == "erg" && !tired:
			rules = append([]func(Context) *Cue{s.form, s.ease, s.empty, s.push}, rules...)
		case ctx.Control == "erg":
			rules = append([]func(Context) *Cue{s.form, s.ease, s.empty}, rules...)
		case tired:
			rules = append([]func(Context) *Cue{s.form, s.ease, s.empty, s.wheel}, rules...)
		default:
			rules = append([]func(Context) *Cue{s.form, s.ease, s.empty, s.goNow, s.push, s.wheel}, rules...)
		}
	} else if ctx.Control != "erg" {
		rules = append([]func(Context) *Cue{s.wheel}, rules...)
	}
	var cue *Cue
	for _, rule := range rules {
		if c := rule(ctx); c != nil && s.rested(c.Kind) {
			cue = c
			break
		}
	}
	s.track(ctx)
	if cue != nil {
		s.said[cue.Kind], s.lastAny = s.seconds, s.seconds
		switch {
		case cue.Kind == "go":
			s.goSaid = true
		case cue.Kind == "spin" && ctx.Climb != nil:
			s.spinSaid = true
		}
	}
	return cue
}

// rested: the kind wasn't said, or not within its own quiet.
func (s *Session) rested(kind string) bool {
	last, said := s.said[kind]
	return !said || s.seconds-last >= cooldownS[kind]
}

// track keeps what the next call compares against: the wheel gap, and the climb (off it, the next
// one may say "go now" again).
func (s *Session) track(ctx Context) {
	if ctx.Climb == nil {
		s.goSaid, s.spinSaid = false, false
	}
	s.lastGap, s.lastWho = ctx.WheelGap, ctx.WheelID
}

// measured: the last n seconds were ridden on measured power (the coach speaks to legs it can
// read: never to the keyboard's watts).
func (s *Session) measured(n int) bool {
	if len(s.recent) < n {
		return false
	}
	have := 0
	for _, x := range s.recent[len(s.recent)-n:] {
		if x.P != nil {
			have++
		}
	}
	return have >= n*8/10
}

// avg is the mean of the last n seconds' power, cadence (seconds pedalling) or heart rate.
func (s *Session) avg(n int, of func(Second) (float64, bool)) (float64, bool) {
	if len(s.recent) < n {
		return 0, false
	}
	sum, have := 0.0, 0
	for _, x := range s.recent[len(s.recent)-n:] {
		if v, ok := of(x); ok {
			sum += v
			have++
		}
	}
	if have < n*8/10 {
		return 0, false
	}
	return sum / float64(have), true
}

func power(x Second) (float64, bool)   { return deref(x.P), x.P != nil }
func cadence(x Second) (float64, bool) { return x.C, x.C > 0 }

func deref(p *float64) float64 {
	if p == nil {
		return 0
	}
	return *p
}

// steadySpeed is the speed (m/s) `watts` holds on a grade (the game's road load, no wind, no draft,
// its 22 m/s cap): the rider's speed to the top at a steady power.
func steadySpeed(watts, grade, mass, cdA float64) float64 {
	surplus := func(v float64) float64 {
		return watts*game.DrivetrainEfficiency - v*game.RoadLoadForce(v, grade, mass, cdA, 0, 0, game.RollingResistance)
	}
	if surplus(22) >= 0 {
		return 22
	}
	lo, hi := 0.0, 22.0
	for range 40 {
		if mid := (lo + hi) / 2; surplus(mid) > 0 {
			lo = mid
		} else {
			hi = mid
		}
	}
	return math.Max(.5, lo)
}

// toTop is the seconds to the climb's top at `watts`.
func toTop(c Climb, watts float64, ctx Context) float64 {
	return c.ToGo / steadySpeed(watts, c.Grade, ctx.MassKg, ctx.CdA)
}

// holdsToTop is the steady power that reaches the top with W′ spent to its reserve, and the
// seconds it takes there (found by turns: the time sets the power, the power the time).
func (s *Session) holdsToTop(c Climb, ctx Context) (watts, seconds float64) {
	r := s.legs()
	spend := math.Max(0, s.wbal-reserve*r.WPrime)
	watts = r.CP
	for range 12 {
		seconds = toTop(c, watts, ctx)
		watts = r.CP + spend/math.Max(30, seconds)
	}
	return watts, toTop(c, watts, ctx)
}

// ease: on a climb, at a power W′ won't last to the top at: what will.
func (s *Session) ease(ctx Context) *Cue {
	c := ctx.Climb
	if s.rider == nil || c == nil || c.ToGo < 150 {
		return nil
	}
	p30, ok := s.avg(30, power)
	if !ok || p30 <= s.legs().CP {
		return nil
	}
	empty, top := s.wbal/(p30-s.legs().CP), toTop(*c, p30, ctx)
	if top < 45 || empty >= .8*top {
		return nil
	}
	// Still riding over it now (the 30 s lags: eased already, nothing to say).
	hold, at := s.holdsToTop(*c, ctx)
	if p10, ok := s.avg(10, power); !ok || p10 <= easeSlack*hold {
		return nil
	}
	w := round5(hold)
	gone := fmt.Sprintf("at %d W your W′ is gone in %s", round5(p30), span(empty))
	if s.wbal <= 0 {
		gone = fmt.Sprintf("at %d W your W′ is spent", round5(p30))
	}
	return &Cue{Kind: "ease", Big: fmt.Sprintf("%s %d W", set(ctx, "Ease to"), w), Small: fmt.Sprintf("%s: the top is %s away%s", gone, span(at), s.fadeNote()), Tone: "easy",
		Say: fmt.Sprintf("Ease to %d watts. The top is %s away.", w, spoken(at))}
}

// empty: off a climb, W′ nearly spent and still riding over CP.
func (s *Session) empty(ctx Context) *Cue {
	r := s.legs()
	if r == nil || s.wbal >= .15*r.WPrime {
		return nil
	}
	if p10, ok := s.avg(10, power); !ok || p10 <= r.CP {
		return nil
	}
	left := int(math.Max(0, math.Round(s.wbal/r.WPrime*100)))
	return &Cue{Kind: "empty", Big: fmt.Sprintf("%s %d W", set(ctx, "Ease under"), int(math.Round(r.CP))), Small: fmt.Sprintf("W′ %d %% left: it comes back below CP", left), Tone: "easy",
		Say: fmt.Sprintf("Ease under %d watts.", int(math.Round(r.CP)))}
}

// goNow: the last few hundred metres of a climb with W′ in hand: spend it.
func (s *Session) goNow(ctx Context) *Cue {
	c, r := ctx.Climb, s.legs()
	if r == nil || c == nil || c.ToGo < 150 || c.ToGo > 500 || s.goSaid || s.wbal < .4*r.WPrime {
		return nil
	}
	p30, ok30 := s.avg(30, power)
	p10, ok10 := s.avg(10, power)
	if !ok30 || !ok10 || p30 >= 1.1*r.CP || p10 >= 1.1*r.CP {
		return nil
	}
	return &Cue{Kind: "go", Big: "Go now", Small: fmt.Sprintf("%s to the top, W′ %d %% left: empty it here", distance(c.ToGo, ctx.Units), int(math.Round(s.wbal/r.WPrime*100))), Tone: "go",
		Say: "Go now. " + spokenDistance(c.ToGo, ctx.Units) + " to the top."}
}

// push: on a climb with most of W′ unspent, riding well under what holds to the top.
func (s *Session) push(ctx Context) *Cue {
	c, r := ctx.Climb, s.legs()
	if r == nil || c == nil || c.ToGo < 300 || s.wbal < .6*r.WPrime {
		return nil
	}
	p30, ok := s.avg(30, power)
	if !ok || p30 < .5*r.CP {
		return nil
	}
	hold, at := s.holdsToTop(*c, ctx)
	if at < 120 || at > pushTopMaxS || p30 >= .85*hold {
		return nil
	}
	if p10, ok := s.avg(10, power); !ok || p10 >= .85*hold {
		return nil
	}
	w := round5(hold)
	return &Cue{Kind: "push", Big: fmt.Sprintf("%s %d W", set(ctx, "Push:"), w), Small: fmt.Sprintf("holds to the top, %s away: W′ %d %% left to spend%s", span(at), int(math.Round(s.wbal/r.WPrime*100)), s.fadeNote()), Tone: "go",
		Say: fmt.Sprintf("Push. %d watts holds to the top.", w)}
}

// memory: at the foot of a timed climb the rider has ridden before, their own past there, once a
// ride: the power of their best (or its time, when the power isn't known), how long, how long ago,
// and their last when another.
func (s *Session) memory(ctx Context) *Cue {
	c := ctx.Climb
	if c == nil || c.Segment == "" || s.memSaid[c.Segment] || c.Into > memoryIntoM {
		return nil
	}
	m := s.memories[c.Segment]
	if m == nil || m.Times == 0 {
		return nil
	}
	s.memSaid[c.Segment] = true
	big, small, say := "Best here "+clock(m.BestMs), ago(m.BestDays), "Your best here: "+spokenClock(m.BestMs)+"."
	if m.BestW > 0 {
		big, small = fmt.Sprintf("Best here %d W", int(math.Round(m.BestW))), clock(m.BestMs)+", "+small
		say = fmt.Sprintf("Your best here: %s, at %d watts.", spokenClock(m.BestMs), int(math.Round(m.BestW)))
	}
	if m.Times > 1 && (m.LastMs != m.BestMs || m.LastDays != m.BestDays) {
		small += fmt.Sprintf(" · last: %s%s", clock(m.LastMs), atPower(m.LastW))
	}
	return &Cue{Kind: "memory", Big: big, Small: small, Tone: "info", Say: say}
}

// clock is a time as m:ss (h:mm:ss past an hour).
func clock(ms float64) string {
	t := int(math.Round(ms / 1000))
	if t >= 3600 {
		return fmt.Sprintf("%d:%02d:%02d", t/3600, t%3600/60, t%60)
	}
	return fmt.Sprintf("%d:%02d", t/60, t%60)
}

// spokenClock is a time said: "12 minutes 40".
func spokenClock(ms float64) string {
	t := int(math.Round(ms / 1000))
	count := func(n int, one string) string {
		if n == 1 {
			return "1 " + one
		}
		return fmt.Sprintf("%d %ss", n, one)
	}
	if t < 60 {
		return count(t, "second")
	}
	if t%60 == 0 {
		return count(t/60, "minute")
	}
	return fmt.Sprintf("%s %d", count(t/60, "minute"), t%60)
}

// atPower: " at 285 W" when the mean power is known.
func atPower(w float64) string {
	if w <= 0 {
		return ""
	}
	return fmt.Sprintf(" at %d W", int(math.Round(w)))
}

// ago: "today", "yesterday", "9 days ago".
func ago(days int) string {
	switch {
	case days <= 0:
		return "today"
	case days == 1:
		return "yesterday"
	}
	return fmt.Sprintf("%d days ago", days)
}

// form: once a ride, five minutes in, today's form when it's past the usual (deep fatigue, or fresh
// legs), with the numbers it comes from.
func (s *Session) form(Context) *Cue {
	f := s.rider.Form
	if f == nil || s.formSaid || s.seconds < formAtS {
		return nil
	}
	nums := fmt.Sprintf("Form %+d (fitness %d less fatigue %d, from your rides)", int(math.Round(f.Form)), int(math.Round(f.Fitness)), int(math.Round(f.Fatigue)))
	switch {
	case f.Form < formTired:
		s.formSaid = true
		return &Cue{Kind: "form", Big: "Go easy today", Small: nums + ": hard efforts cost more today", Tone: "easy", Say: "Tired legs today. Go easy."}
	case f.Form > formFresh && !f.Today:
		// (Not after a ride today: those legs aren't fresh, whatever the numbers.)
		s.formSaid = true
		return &Cue{Kind: "form", Big: "Fresh legs today", Small: nums + ": a good day for a hard effort", Tone: "go", Say: "Fresh legs today."}
	}
	return nil
}

// wheel: the rider ahead pulling away, the gap still closable, at a speed where the draft counts
// (from 8 m/s, about 29 km/h: on a slow climb it's worth little).
func (s *Session) wheel(ctx Context) *Cue {
	g := ctx.WheelGap
	if g < 6 || g > 40 || s.lastGap <= 0 || g-s.lastGap < 3 || ctx.WheelID == "" || ctx.WheelID != s.lastWho {
		return nil
	}
	if v, ok := s.avg(10, speed); !ok || v < 8 {
		return nil
	}
	return &Cue{Kind: "wheel", Big: "Back on the wheel", Small: distance(g, ctx.Units) + " and growing: closing it now costs least", Tone: "go",
		Say: "Back on the wheel."}
}

// speed: the rider's speed that second (m/s).
func speed(x Second) (float64, bool) { return x.V, x.V > 0 }

// set says a watts cue in ERG as what to set the trainer to (it holds the watts, not the legs).
func set(ctx Context, verb string) string {
	if ctx.Control == "erg" {
		return "Set ERG to"
	}
	return verb
}

// spin: grinding a low cadence at a hard effort (or a very low one at any), where the rider shifts.
func (s *Session) spin(ctx Context) *Cue {
	if ctx.Control == "gears" {
		return nil
	}
	ref := 200.0
	if s.rider != nil {
		ref = s.legs().CP
	}
	c30, ok30 := s.avg(30, cadence)
	p30, _ := s.avg(30, power)
	c60, ok60 := s.avg(60, cadence)
	p60, _ := s.avg(60, power)
	if ctx.Climb != nil && s.spinSaid {
		return nil
	}
	low := 65.0
	if ctx.Climb != nil && ctx.Climb.Grade >= steepSpin {
		low = 55
	}
	slow := 0.0
	switch {
	case ok30 && c30 < low && p30 >= .9*ref:
		slow = c30
	case ok60 && c60 < 55 && p60 >= .6*ref:
		slow = c60
	default:
		return nil
	}
	small := "shift easier: 75-90 rpm takes the load off your legs"
	if ctx.Control == "erg" {
		small = "ERG holds the watts: spun faster, they weigh less on your legs"
	}
	return &Cue{Kind: "spin", Big: fmt.Sprintf("Spin: %d rpm", int(math.Round(slow))), Small: small, Tone: "info", Say: "Spin a little faster."}
}

// drift: from 45 minutes in, the same power costing over 5 % more beats than it did early on.
func (s *Session) drift(Context) *Cue {
	if len(s.minutes) < 45 {
		return nil
	}
	// Friel's decoupling holds power steady: within 5 %, and the heart risen (a heart that fell with
	// the power isn't drift).
	base, late := efOver(s.minutes[10:25]), efOver(s.minutes[len(s.minutes)-10:])
	if base.ef == 0 || late.ef == 0 || math.Abs(late.p/base.p-1) > .05 || late.hr <= base.hr {
		return nil
	}
	d := 1 - late.ef/base.ef
	if d <= .05 {
		return nil
	}
	return &Cue{Kind: "drift", Big: fmt.Sprintf("Heart up %d %%", int(math.Round(d*100))), Small: "for the same power: drink, and ease 5 % if it keeps climbing", Tone: "easy",
		Say: "Your heart is drifting up. Drink."}
}

type efWindow struct{ ef, p, hr float64 }

// efOver is the power per beat over whole minutes ridden with both (8 in 10 seconds at least).
func efOver(ms []minute) efWindow {
	p, hr, n := 0.0, 0.0, 0
	for _, m := range ms {
		if m.n >= 48 {
			p += m.p / m.n
			hr += m.hr / m.n
			n++
		}
	}
	if n < len(ms)*8/10 || hr == 0 {
		return efWindow{}
	}
	return efWindow{ef: p / hr, p: p / float64(n), hr: hr / float64(n)}
}

// fuel: from an hour in, every half hour: 30-60 g of carbohydrate an hour, up to 90 past 2.5 hours.
func (s *Session) fuel(Context) *Cue {
	if s.seconds < 60*60 {
		return nil
	}
	small := "an hour in: 30-60 g of carbs an hour keeps the legs going"
	if s.seconds >= 150*60 {
		small = "past 2½ hours: up to 90 g of carbs an hour"
	}
	return &Cue{Kind: "fuel", Big: "Eat and drink", Small: small, Tone: "info", Say: "Eat and drink."}
}

func round5(w float64) int { return int(math.Round(w/5) * 5) }

// span is a duration as the cue says it: seconds under 90, else minutes.
func span(s float64) string {
	if s < 90 {
		return fmt.Sprintf("%d s", int(math.Round(s)))
	}
	return fmt.Sprintf("%d min", int(math.Round(s/60)))
}

func spoken(s float64) string {
	if s < 90 {
		return fmt.Sprintf("%d seconds", int(math.Round(s)))
	}
	return fmt.Sprintf("%d minutes", int(math.Round(s/60)))
}

// distance in the rider's units, as units.ts fmtGap: metres to 10, km from one; feet to 10 under
// 0.2 mi, miles from there.
func distance(m float64, units string) string {
	if units == "imperial" {
		if m < .2*metresPerMile {
			return fmt.Sprintf("%d ft", int(math.Round(m*feetPerMetre/10)*10))
		}
		return fmt.Sprintf("%.1f mi", m/metresPerMile)
	}
	if m >= 1000 {
		return fmt.Sprintf("%.1f km", m/1000)
	}
	return fmt.Sprintf("%d m", int(math.Round(m/10)*10))
}

// metresPerMile, feetPerMetre: as units.ts.
const metresPerMile, feetPerMetre = 1609.344, 3.280839895

// spokenDistance: imperial as cues.ts says it (feet under 0.2 mi, then miles).
func spokenDistance(m float64, units string) string {
	if units == "imperial" {
		if m < .2*metresPerMile {
			return fmt.Sprintf("%d feet", int(math.Round(m*feetPerMetre/50)*50))
		}
		return fmt.Sprintf("%.1f miles", m/metresPerMile)
	}
	return fmt.Sprintf("%d metres", int(math.Round(m/10)*10))
}
