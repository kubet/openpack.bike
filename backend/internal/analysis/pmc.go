package analysis

import (
	"math"
	"time"
)

// DayLoad is the training stress (TSS) of a calendar day; loads on the same day add up.
type DayLoad struct {
	Day time.Time
	TSS float64
}

// PMCDay is one day of the performance management chart.
type PMCDay struct {
	Day  string  `json:"day"` // YYYY-MM-DD
	TSS  float64 `json:"tss"`
	CTL  float64 `json:"ctl"`  // fitness: load weighted over about 42 days
	ATL  float64 `json:"atl"`  // fatigue: load weighted over about 7 days
	TSB  float64 `json:"tsb"`  // form: yesterday's CTL − ATL, so today's ride doesn't count against today
	Ramp float64 `json:"ramp"` // CTL now less CTL 7 days earlier
}

// Time constants (days) of fitness and fatigue.
const (
	ctlDays = 42
	atlDays = 7
)

// PMC steps through every calendar day from the first load (or from, if earlier) to `to`, a day
// without a ride counting 0, and returns the days from `from` to `to`. CTL and ATL are exponentially
// weighted averages of daily TSS: each day moves them k = 1 − e^(−1/τ) of the way to that day's
// TSS. Days are the dates as given, whatever their time zone.
func PMC(days []DayLoad, from, to time.Time) []PMCDay {
	from, to = civil(from), civil(to)
	out := []PMCDay{}
	if to.Before(from) {
		return out
	}
	load := map[time.Time]float64{}
	start := from
	for _, d := range days {
		day := civil(d.Day)
		load[day] += d.TSS
		if day.Before(start) {
			start = day
		}
	}
	kCTL, kATL := 1-math.Exp(-1.0/ctlDays), 1-math.Exp(-1.0/atlDays)
	var ctl, atl float64
	var week [7]float64 // CTL of the last 7 days, by day number mod 7 (0 before the first)
	for i, day := 0, start; !day.After(to); i, day = i+1, day.AddDate(0, 0, 1) {
		tss := load[day]
		tsb := ctl - atl
		ctl += kCTL * (tss - ctl)
		atl += kATL * (tss - atl)
		ramp := ctl - week[i%7]
		week[i%7] = ctl
		if day.Before(from) {
			continue
		}
		out = append(out, PMCDay{Day: day.Format(time.DateOnly), TSS: round(tss, 1), CTL: round(ctl, 2),
			ATL: round(atl, 2), TSB: round(tsb, 2), Ramp: round(ramp, 2)})
	}
	return out
}

// civil is midnight UTC on t's date in t's own location.
func civil(t time.Time) time.Time {
	y, m, d := t.Date()
	return time.Date(y, m, d, 0, 0, 0, 0, time.UTC)
}
