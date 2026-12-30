package game

import "math"

// Pack riders (src/server/pack.ts): bots that ride as a bunch on the same physics as people. The
// rider at the front sets the pace (the pack's W/kg at its own weight); the rest ride the wheel
// ahead; the front eases for a human dropped behind; a rider holds up to 150% of threshold on an
// anaerobic reserve, its threshold once that is spent.

type PackRider struct {
	Name       string
	FTP        float64 // sustainable power, W
	WeightKg   float64 // body weight; the bike's is added
	SurgeEvery float64 // mean seconds between surges
}

// Pack is a steady pack: a spread of abilities around a keyboard rider's 220 W.
var Pack = []PackRider{
	{Name: "Mara", FTP: 215, WeightKg: 64, SurgeEvery: 420},
	{Name: "Tobi", FTP: 245, WeightKg: 72, SurgeEvery: 300},
	{Name: "Lena", FTP: 200, WeightKg: 58, SurgeEvery: 600},
	{Name: "Jovan", FTP: 190, WeightKg: 84, SurgeEvery: 900},
	{Name: "Sofi", FTP: 265, WeightKg: 68, SurgeEvery: 360},
}

// PackLevel is the pack a rider asks for: its strength, or none.
type PackLevel string

const (
	PackOff    PackLevel = "off"
	PackEasy   PackLevel = "easy"
	PackSteady PackLevel = "steady"
	PackStrong PackLevel = "strong"
	// PackMatch rides at the host's own W/kg, each rider keeping its place in the spread.
	PackMatch PackLevel = "match"
)

var packStrength = map[PackLevel]float64{PackEasy: .8, PackSteady: 1, PackStrong: 1.25}

func ValidPackLevel(l PackLevel) bool { return l == PackOff || l == PackMatch || packStrength[l] > 0 }

// PackFTP is a steady pack's average FTP (W), and a rider's when theirs is unknown.
const PackFTP = 220.0

// packWkg is the pack's average W/kg (summed in the pack's order, as the TypeScript does).
var packWkg = func() float64 {
	sum := 0.0
	for _, r := range Pack {
		sum += r.FTP / r.WeightKg
	}
	return sum / float64(len(Pack))
}()

// RiderFtp is a rider's FTP as the room keeps it (W); unknown or out of range: PackFTP.
func RiderFtp(v *float64) float64 {
	if !finite(v) || *v < 50 || *v > 600 {
		return PackFTP
	}
	return jsRound(*v)
}

// PackRiderAt is the pack's index-th rider at a strength, or at the host's W/kg (PackMatch).
func PackRiderAt(index int, level PackLevel, hostWkg float64) PackRider {
	r := Pack[index]
	if level == PackMatch {
		r.FTP = jsRound(r.FTP * hostWkg / packWkg)
	} else {
		r.FTP = jsRound(r.FTP * packStrength[level])
	}
	return r
}

// PackState: Gap is the wheel gap (m) the rider sits at; Reserve its anaerobic reserve (J), -1 until it rides.
type PackState struct{ Power, SurgeUntil, NextSurge, Phase, Gap, Reserve float64 }

// NewPackState: now is the room's clock (s), so the first surge comes 1-5 minutes into this pack's ride.
func NewPackState(seed int, now float64) PackState {
	return PackState{NextSurge: now + 60 + float64((seed*97)%240), Phase: float64(seed) * 1.7, Gap: .45 + .125*float64(seed%3), Reserve: -1}
}

// WaitM: the front waits for a human dropped up to this far behind (m).
const WaitM = 300.0

// StoppedMps: a person under this speed (m/s) isn't riding: one the pack waits for, pulling up on
// WaitBrake (about 1 m/s²: coasting alone a bunch rolls on 200 m). A walking pace: at 2 m/s a 150 W
// rider climbing 8.6 % was "stopped", and every bot braked and stood on and off all the way up.
const (
	StoppedMps = .7
	WaitBrake  = .25
)

type PackSituation struct {
	Grade, Speed, Time float64
	WheelAhead         float64 // gap to the nearest riding rider ahead within 40 m, or -1
	WheelSpeed         float64 // its speed
	HumanBehind        float64 // gap to a person behind within WaitM, or -1
	HumanDrafts        bool    // that person is on a wheel
	// HumanStopped: that person isn't riding yet (or has stopped: under StoppedMps), and no other
	// person rides within WaitM: the pack waits for them, rolling to a halt, rather than riding off.
	HumanStopped bool
	PaceWkg      float64 // the bunch's W/kg at the front: the pack's average at its strength
	Hold         func(speed float64) float64
	Racing       bool // a wheel that goes is chased on the reserve, not let go
	// In a race: metres to its line, where each bot kicks (its own distance out, KickM), and whether
	// it is a time trial (no wheel to follow: each rides its own pace, TTShare).
	ToLine float64
	TT     bool
	// In a race: off the back of the bots' lead (over ChaseM behind the first of them): it rides at
	// least its own race pace, chasing.
	Chase bool
}

// A racing bot's kick for the line: from 200-360 m out (by rider), at about 2-2.8 times its
// threshold on its reserve. Without one a bunch finish was always the person's: the bots rode the
// last metres at their flat pace, nose to tail. As pack.ts.
const (
	KickM = 200.0
	KickX = 2.4
	// TTShare: a time trial's own pace (a share of threshold, more up a climb, less down): the bots
	// sat on the person's wheel, a wheel that gives no draft, and finished a second behind whatever
	// they rode.
	TTShare = .97
	// ChaseM: a racing bot this far behind the first bot (m) has lost the bots' group: it chases at
	// its own race pace. It rode the bunch's easy pace alone, or held a fading wheel up a rise, and
	// finished slower than it time-trials (Sofi, the strongest, 64 s down on Dune Rollers behind
	// Jovan). The bots' answer to a person's attack is the wheel's as before (Racing).
	ChaseM = 60.0
)

// reserveOf is a rider's anaerobic reserve (J): the keyboard rider's, scaled to its threshold.
func reserveOf(ftp float64) float64 { return ReserveJ * ftp / KeyboardThresholdW }

// PackPower is the bot's power for one step: on a wheel what holds it, at the front the bunch's
// pace; then surges, its limit, smoothing, and the reserve drawn or refilled.
func PackPower(r PackRider, st *PackState, s PackSituation, dt float64) float64 {
	g := s.Grade
	intensity := .78
	if g > .02 {
		intensity = .78 + math.Min(.37, (g-.02)*5.3)
	} else if g < -.02 {
		intensity = math.Max(.25, .7+(g+.02)*8)
	}
	if g < -.03 && s.Speed > 12.5 {
		intensity = 0
	}
	if s.Speed > 16 {
		intensity = 0
	}
	full := reserveOf(r.FTP)
	if st.Reserve < 0 {
		st.Reserve = full
	}
	if s.Time >= st.NextSurge {
		length := 15 + (math.Sin(st.Phase*13.1+s.Time)*.5+.5)*10
		st.SurgeUntil = s.Time + length
		climb := 1.0
		if g > .03 {
			climb = .6
		}
		st.NextSurge = s.Time + r.SurgeEvery*(.6+(math.Sin(st.Phase*7.3+s.Time*.01)*.5+.5)*.8)*climb
	}
	waiting := s.HumanBehind >= 0 && s.HumanBehind > 4 && !s.HumanDrafts
	ease := 1.0
	if waiting {
		ease = 1 - math.Min(.3, .14+math.Max(0, s.HumanBehind-10)*.0032)
	}
	pace := intensity * s.PaceWkg * r.WeightKg * (1 + .04*math.Sin(s.Time*.11+st.Phase)) * ease
	target := pace
	if s.WheelAhead >= 0 && !(s.Racing && s.TT) {
		target = s.Hold(s.WheelSpeed + math.Max(-1.5, math.Min(2.5, .5*(s.WheelAhead-bikeLenM-st.Gap))))
		if !s.Racing {
			target = math.Min(target, r.FTP*1.05)
		}
		if waiting {
			target = math.Min(target, pace)
		}
	}
	if s.Time < st.SurgeUntil && intensity > 0 && !waiting {
		target = math.Max(target, r.FTP*1.4)
	}
	// Its own race pace (a share of threshold, more up a climb, less down): a time trial's, and a
	// chase's off the back of the bots' lead.
	own := 0.0
	if intensity != 0 {
		f := 1.0
		if g > .02 {
			f = math.Min(1.12, 1+(g-.02)*3)
		} else if g < -.02 {
			f = .8
		}
		own = r.FTP * TTShare * f
	}
	if s.Racing && s.TT {
		target = own
	} else if s.Racing && s.Chase {
		target = math.Max(target, own)
	}
	kick := 0.0
	if s.Racing && s.ToLine < KickM+40*math.Mod(st.Phase, 4) {
		kick = r.FTP * KickX * (.85 + .1*math.Mod(st.Phase, 3))
		target = kick
	}
	// A person who hasn't set off (loading in, the first ride's questions, a stop): the pack waits.
	if waiting && s.HumanStopped {
		target = 0
	}
	limit := r.FTP * (1 + .5*math.Min(1, st.Reserve/(full*.15)))
	if st.Reserve > 0 {
		limit = math.Max(limit, kick)
	}
	target = math.Max(0, math.Min(limit, target))
	st.Power += (target - st.Power) * math.Min(1, dt/.6)
	power := math.Max(0, st.Power)
	if power > r.FTP {
		st.Reserve = math.Max(0, st.Reserve-(power-r.FTP)*dt)
	} else {
		st.Reserve = math.Min(full, st.Reserve+(full-st.Reserve)*(1-power/r.FTP)*dt/60)
	}
	return power
}

// PackStarts places the pack around the rider who brings it (station from): a group just up the
// road and, on loops, one rider just behind.
func PackStarts(length float64, closed bool, from float64) []float64 {
	end := math.Max(0, length-5)
	at := func(d float64) float64 {
		if closed {
			return math.Mod(math.Mod(from+d, length)+length, length)
		}
		return math.Max(0, math.Min(end, from+d))
	}
	out := []float64{at(22), at(34), at(58), at(140)}
	if closed {
		return append(out, at(-30))
	}
	return append(out, at(260))
}
