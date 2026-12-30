package coach

// The free ride's state: one word held while riding (HARDER, HOLD, EASIER, RECOVER, and a SPIN
// hint), from the road ahead and the rider's own model. Each point of the road has a band of power:
// the ride's intent (a share of the rider's CP as they are now, their fade in it), raised on a climb
// and into a headwind by about 1 % a per cent of grade (at most 10 %), lowered on a descent; a
// descent or a speed the legs can't add to is for recovering. The rider's last 10 s against the
// band set the word, with delays, a margin and a least time in each, so it doesn't flicker.
//
// The research behind it (scratchpad research/coach-states.md): riding a little harder up and
// into the wind and easier down is faster at no extra cost (+5 % on 5 % climbs: Atkinson, Peacock
// & Law 2007; gradient-matched power 2.9 % faster in the field: Cangley et al. 2011; ±5 % costs
// nothing measurable: Liedl et al. 1999); the gain, caps and timings here are engineering choices.

import (
	"fmt"
	"math"

	"openpack/backend/internal/game"
)

// Ahead is the road from the rider on: each step's mean grade (per mille) and headwind (dm/s).
type Ahead struct {
	StepM  float64   `json:"stepM"`
	Grades []float64 `json:"grades"`
	Winds  []float64 `json:"winds"`
}

// State is the free ride's word now: harder, hold, easier or recover; the band of power (W) it is
// held against here; spin when the cadence is low for the work; the intent it rides; and why, in
// a few words.
type State struct {
	Kind   string  `json:"kind"`
	Lo     float64 `json:"lo"`
	Hi     float64 `json:"hi"`
	Spin   bool    `json:"spin,omitempty"`
	Intent string  `json:"intent"`
	Why    string  `json:"why"`
}

// intents: each one's band and climb ceiling as shares of CP (as the rider is now).
var intents = map[string]struct{ lo, hi, ceil float64 }{
	"easy":   {.45, .62, .70},
	"steady": {.60, .75, .82},
	"hard":   {.80, .90, 1.00},
}

const (
	paceGain     = .01 // power per per cent of climbing grade
	paceGainMax  = .10 // the most a climb or headwind adds
	paceDrop     = .10 // power taken off per per cent of descent
	paceDropMin  = .5  // the least of the band a descent leaves
	recoverGrade = -.03
	recoverOut   = -.02 // and leaves recovery once the road is over this
	spinOutMs    = 16.0 // past about 58 km/h the legs add little: recover
	carriedRiseM = 4.0  // a rise momentum carries (v²/2g at 35 km/h): ridden as the flat
	leadS        = 4.0  // the band is read this far ahead: the word comes as the road does
	windowMinM   = 200.0
	windowS      = 30.0
	bandMinW     = 8.0 // the band at least ±this
	dwellS       = 15  // the least time in a state
	marginOut    = .03 // back inside the band by this to leave HARDER / EASIER (10 s power)
	// A word comes when the ride is plainly off the band: its mean over judgeFlatS (judgeClimbS on a
	// climb, where pacing counts most) this far outside, and the last 10 s outside too (a rider
	// who has just corrected isn't told again). Real rides (production's, replayed) flipped
	// EASIER/HOLD every 10-20 s on a 10 s mean a few watts over the band.
	marginIn    = .05
	judgeFlatS  = 30
	judgeClimbS = 15
	formEasy    = -25 // form under this: an auto ride is easy
)

// pace is a session's state machine.
type pace struct {
	kind    string
	since   int   // the session second it began
	changes []int // when it changed (the last minute's)
	spin    bool
}

// State is the free ride's word now, or nil: no legs to read (no model nor FTP), the keyboard, or
// no road ahead (a client from before states).
func (s *Session) State(ctx Context) *State {
	r := s.legs()
	// (In ERG the trainer holds the watts: no word to the legs about them.)
	if r == nil || !statesOn(ctx) || !s.measured(10) {
		return nil
	}
	model := r.From != "ftp"
	intent := ctx.Intent
	if _, ok := intents[intent]; !ok {
		intent = "steady"
		if s.rider.Form != nil && s.rider.Form.Form < formEasy {
			intent = "easy"
		}
	}
	in := intents[intent]
	base := (in.lo + in.hi) / 2 * r.CP
	v := s.lastSpeed()
	g, road, air, rise, climbM, climbG := effectiveGrade(*ctx.Ahead, v, base, ctx)
	m := 1.0
	switch {
	// (Momentum carries a short rise, not a headwind.)
	case g > 0 && (rise >= carriedRiseM || air > .005):
		m = 1 + math.Min(paceGainMax, paceGain*g*100)
	case g < 0:
		m = math.Max(paceDropMin, 1+paceDrop*g*100)
	}
	lo, hi := in.lo*r.CP*m, in.hi*r.CP*m
	// A climb raises the band to the intent's ceiling at most (a hard ride's is CP: the band never
	// asks for W′; a rider who spends it hears it back, spent).
	hi = math.Min(hi, in.ceil*r.CP)
	if hi-lo < 2*bandMinW {
		mid := (hi + lo) / 2
		lo, hi = math.Max(0, mid-bandMinW), mid+bandMinW
	}
	// A descent (or a speed the legs can't add to) is for recovering; it lasts until the road is under
	// −2 % again (a margin: a road around −3 % doesn't flip it back and forth).
	spinOut := steadySpeed(lo, g, ctx.MassKg, ctx.CdA) >= spinOutMs
	descent, stillDown := g <= recoverGrade || spinOut, g <= recoverOut || spinOut
	spent := intent == "hard" && model && s.wbal < .3*r.WPrime
	// A steady ride over CP now (spending W′): EASIER. (Not for W′ still coming back from an effort
	// already over: the rider under CP is doing as asked.)
	p10, _ := s.avg(10, power)
	steadyW := intent != "hard" && model && s.wbal < .95*r.WPrime && p10 > r.CP
	kind := s.pace.next(s, lo, hi, climbM > 0, descent, stillDown, spent, steadyW, intent, model, r)
	why := s.paceWhy(kind, road, air, climbM, climbG, descent, spent, steadyW, intent, r, ctx.Units)
	// Spin: under 60 rpm for 15 s at the band's work (a hint, not a state); gone over 70. Not in
	// smart or auto gears, which hold the cadence.
	if c, ok := s.avg(15, cadence); ok && c < 60 && s.lastPower(15) >= .9*(lo+hi)/2 && ctx.Control != "gears" {
		s.pace.spin = true
	} else if c, ok := s.avg(5, cadence); !ok || c > 70 {
		s.pace.spin = false
	}
	return &State{Kind: kind, Lo: math.Round(lo), Hi: math.Round(hi), Spin: s.pace.spin && kind != "recover", Intent: intent, Why: why}
}

// statesOn: the client sends the road ahead (it shows the states), and the trainer isn't in ERG.
func statesOn(ctx Context) bool {
	return ctx.Ahead != nil && ctx.Ahead.StepM > 0 && len(ctx.Ahead.Grades) > 0 && ctx.Control != "erg"
}

// next steps the state machine (dwell, delays, margins, the flicker guard).
func (p *pace) next(s *Session, lo, hi float64, climbing, descent, stillDown, spent, steadyW bool, intent string, model bool, r *Rider) string {
	now := s.seconds
	for len(p.changes) > 0 && now-p.changes[0] > 60 {
		p.changes = p.changes[1:]
	}
	slow := 1
	if len(p.changes) > 3 {
		slow = 2
	}
	set := func(kind string) string {
		if kind != p.kind {
			p.kind, p.since = kind, now
			p.changes = append(p.changes, now)
		}
		return p.kind
	}
	if p.kind == "" {
		p.kind, p.since = "hold", now
	}
	// Recovering: until the road gives the legs work again (and a hard ride's W′ is back to 60 %),
	// and at least dwellS.
	if p.kind == "recover" {
		if stillDown || spent || (intent == "hard" && model && s.wbal < .6*r.WPrime) || now-p.since < dwellS {
			return p.kind
		}
		return set("hold")
	}
	// A descent is the road's own: no waiting to say it (nor the least time in the state before).
	if descent {
		return set("recover")
	}
	if now-p.since < dwellS {
		return p.kind
	}
	if spent {
		return set("recover")
	}
	switch p.kind {
	case "harder":
		if s.rollingOver(10, 3, func(w float64) bool { return w >= lo*(1+marginOut) }) {
			return set("hold")
		}
	case "easier":
		if s.rollingOver(10, 3, func(w float64) bool { return w <= hi*(1-marginOut) }) {
			return set("hold")
		}
	default:
		over, judge := 8, judgeFlatS
		if climbing {
			over, judge = 5, judgeClimbS
		}
		if steadyW || (s.rollingOver(judge, over*slow, func(w float64) bool { return w > hi*(1+marginIn) }) && s.rollingOver(10, 1, func(w float64) bool { return w > hi })) {
			return set("easier")
		}
		// (A descent is RECOVER's: anywhere else, under the band is HARDER, a gentle downhill or a
		// tailwind included; it was HOLD there, to a rider coasting.)
		if s.rollingOver(judge, 8*slow, func(w float64) bool { return w < lo*(1-marginIn) }) && s.rollingOver(10, 1, func(w float64) bool { return w < lo }) {
			return set("harder")
		}
	}
	return p.kind
}

// rollingOver: the mean power over `win` seconds held `ok` at each of the last n seconds.
func (s *Session) rollingOver(win, n int, ok func(float64) bool) bool {
	if len(s.recent) < n+win-1 {
		return false
	}
	for end := len(s.recent) - n; end < len(s.recent); end++ {
		sum, have := 0.0, 0
		for _, x := range s.recent[end-win+1 : end+1] {
			if x.P != nil {
				sum += *x.P
				have++
			}
		}
		if have < win*8/10 || !ok(sum/float64(have)) {
			return false
		}
	}
	return true
}

func (s *Session) lastSpeed() float64 {
	if v, ok := s.avg(5, speed); ok {
		return v
	}
	return 8
}

func (s *Session) lastPower(n int) float64 {
	p, _ := s.avg(n, power)
	return p
}

// effectiveGrade is the grade a rider at speed v meets over the window ahead (from leadS on, at
// least windowMinM or windowS of riding), a headwind counted as the grade it equals at the speed
// `base` holds there (Swain 1997); the road's own grade and the headwind's part apart; the
// window's rise (m); and, when a climb (2 % and more) begins in the window, how long it runs (m)
// and its own mean grade.
func effectiveGrade(a Ahead, v, base float64, ctx Context) (grade, road, air, rise, climbM, climbG float64) {
	from := v * leadS
	length := math.Max(windowMinM, v*windowS)
	var gSum, wSum, n float64
	for i := range a.Grades {
		at := float64(i) * a.StepM
		if at+a.StepM <= from || at >= from+length {
			continue
		}
		g, w := a.Grades[i]/1000, 0.0
		if i < len(a.Winds) {
			w = a.Winds[i] / 10
		}
		gSum += g
		wSum += w
		n++
		if g > 0 {
			rise += g * a.StepM
		}
	}
	if n == 0 {
		return 0, 0, 0, 0, 0, 0
	}
	g, w := gSum/n, wSum/n
	speed := steadySpeed(base, g, ctx.MassKg, ctx.CdA)
	air = .5 * game.AirDensity * ctx.CdA * ((speed+w)*math.Abs(speed+w) - speed*speed) / (ctx.MassKg * game.Gravity)
	grade, road = g+air, g
	// The climb: from the window's first step of 2 % and more, while they last.
	for i := int(from / a.StepM); i < len(a.Grades) && float64(i)*a.StepM < from+length; i++ {
		if a.Grades[i] >= 20 {
			sum := 0.0
			for j := i; j < len(a.Grades) && a.Grades[j] >= 20; j++ {
				climbM += a.StepM
				sum += a.Grades[j] / 1000
			}
			climbG = sum / (climbM / a.StepM)
			break
		}
	}
	return grade, road, air, rise, climbM, climbG
}

// paceWhy is the state's reason, in a few words: what the road does, or the legs.
func (s *Session) paceWhy(kind string, road, air, climbM, climbG float64, descent, spent, steadyW bool, intent string, r *Rider, units string) string {
	pct := int(math.Round(road * 100))
	switch {
	case kind == "recover" && descent:
		return "downhill: let it run"
	case kind == "recover" && spent:
		return fmt.Sprintf("W′ %d %%: recover", int(math.Round(s.wbal/r.WPrime*100)))
	case kind == "easier" && steadyW:
		return "over your CP: keep it " + intent
	case climbM >= 200:
		return fmt.Sprintf("%d %% for %s", int(math.Round(climbG*100)), distance(climbM, units))
	case pct >= 2 || pct <= -2:
		return fmt.Sprintf("%d %% ahead", pct)
	case air >= .01:
		return "into the wind"
	case air <= -.01:
		return "wind behind"
	}
	return intent + " on the flat"
}
