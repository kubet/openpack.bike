package analysis

import (
	"slices"
	"time"
)

// RideFacts is what a ride's analysis says of how it was ridden: its summary and zones (no series).
type RideFacts struct {
	At      time.Time
	Summary Summary
	Zones   Zones
}

// Riding is how a rider rides, from all their analysed rides: the last RidingWindow's rides and
// riding time, how hard (Mix), their cadence, how much power a heartbeat buys (EF) now and in the
// window before, and the highest heart rate any ride reached.
type Riding struct {
	Rides   int     `json:"rides"`
	MovingS float64 `json:"movingS"`
	Mix     *Mix    `json:"mix,omitempty"`
	Cadence float64 `json:"cadence,omitempty"` // rpm while pedalling, over the rides' moving time
	// EF: power per heartbeat (W/bpm), the median of the window's rides of efRideS or more on
	// measured power with a heart rate; it rises as aerobic fitness does (Friel's efficiency factor).
	EF       float64 `json:"ef,omitempty"`
	EFRides  int     `json:"efRides,omitempty"`
	EFBefore float64 `json:"efBefore,omitempty"` // the same over the window before; 0 with none
	HRSeen   float64 `json:"hrSeen,omitempty"`   // bpm: the most any ride reached
}

// Mix is the window's riding time by how hard it was: easy (power zones 1-2, under 75 % of FTP;
// heart rate under 70 % of its max), steady (to 105 % of FTP; 90 % of max), hard (over), from each
// ride's power zones, else its heart-rate zones. From: power, hr or both.
type Mix struct {
	Easy   float64 `json:"easy"`
	Steady float64 `json:"steady"`
	Hard   float64 `json:"hard"`
	From   string  `json:"from"`
}

// RidingWindow is how far back "how you ride" looks; efRideS the least a ride's EF counts from
// (a few minutes' warm-up says little of the heart).
const (
	RidingWindow = 42 * 24 * time.Hour
	efRideS      = 1200
)

// RidingFrom sums up the rides (any order) as of `now`.
func RidingFrom(rides []RideFacts, now time.Time) Riding {
	var r Riding
	from, before := now.Add(-RidingWindow), now.Add(-2*RidingWindow)
	var mix Mix
	var power, hr bool
	var cadenceS, efNow, efBefore []float64
	cadence := 0.0
	for _, f := range rides {
		s := f.Summary
		if s.HR != nil {
			r.HRSeen = max(r.HRSeen, s.HR.Max)
		}
		ef := 0.0
		if s.HR != nil && s.HR.Avg > 0 && s.Power.Source == "measured" && s.Power.NP > 0 && s.MovingS >= efRideS {
			ef = s.Power.NP / s.HR.Avg
		}
		if f.At.Before(from) {
			if ef > 0 && !f.At.Before(before) {
				efBefore = append(efBefore, ef)
			}
			continue
		}
		if f.At.After(now) {
			continue
		}
		r.Rides++
		r.MovingS += s.MovingS
		if ef > 0 {
			efNow = append(efNow, ef)
		}
		if s.Cadence != nil && s.Cadence.Avg > 0 {
			cadence += s.Cadence.Avg * s.MovingS
			cadenceS = append(cadenceS, s.MovingS)
		}
		switch {
		case len(f.Zones.Power) > 0:
			power = true
			for _, z := range f.Zones.Power {
				mix.add(z.Zone <= 2, z.Zone >= 5, z.Seconds)
			}
		case len(f.Zones.HR) > 0:
			hr = true
			for _, z := range f.Zones.HR {
				mix.add(z.Zone <= 2, z.Zone >= 5, z.Seconds)
			}
		}
	}
	if total := sum(cadenceS); total > 0 {
		r.Cadence = round(cadence/total, 0)
	}
	if power || hr {
		mix.From = map[[2]bool]string{{true, false}: "power", {false, true}: "hr", {true, true}: "both"}[[2]bool{power, hr}]
		r.Mix = &mix
	}
	if len(efNow) > 0 {
		r.EF, r.EFRides = round(median(efNow), 2), len(efNow)
	}
	if len(efBefore) > 0 {
		r.EFBefore = round(median(efBefore), 2)
	}
	r.MovingS = round(r.MovingS, 0)
	return r
}

func (m *Mix) add(easy, hard bool, seconds int) {
	switch {
	case easy:
		m.Easy += float64(seconds)
	case hard:
		m.Hard += float64(seconds)
	default:
		m.Steady += float64(seconds)
	}
}

func sum(xs []float64) float64 {
	t := 0.0
	for _, x := range xs {
		t += x
	}
	return t
}

func median(xs []float64) float64 {
	s, n := slices.Sorted(slices.Values(xs)), len(xs)
	if n%2 == 1 {
		return s[n/2]
	}
	return (s[n/2-1] + s[n/2]) / 2
}

// LTHRShare is a rider's threshold heart rate as a share of their max: about 90 % (an estimate;
// the heart's own lactate threshold runs 85-92 % of max in most riders).
const LTHRShare = 0.9

// FallbackLoad is a ride's training load when no FTP was set for it, TSS-like (an hour at threshold
// is 100): its normalized power against the power model's FTP (eftp), else its average heart rate
// against LTHRShare of the rider's max (hrMax, as they set it). 0 and "" when neither is known.
// None for a keyboard ride (play: no load, as no badge), and counted over the ride's pedalled
// seconds (Power.S) as its TSS is, when it has them.
func FallbackLoad(s Summary, eftp, hrMax float64) (float64, string) {
	if s.Power.Source == "keyboard" || s.Power.Source == "none" {
		return 0, ""
	}
	hours := s.MovingS / 3600
	if s.Power.S > 0 {
		hours = float64(s.Power.S) / 3600
	}
	if eftp > 0 && (s.Power.Source == "measured" || s.Power.Source == "mixed" || s.Power.Source == "estimated") && s.Power.NP > 0 {
		in := s.Power.NP / eftp
		return round(hours*in*in*100, 1), "model"
	}
	if hrMax > 0 && s.HR != nil && s.HR.Avg > 0 {
		in := s.HR.Avg / (LTHRShare * hrMax)
		return round(hours*in*in*100, 1), "hr"
	}
	return 0, ""
}
