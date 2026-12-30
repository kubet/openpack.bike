package analysis

import (
	"math"
	"testing"
	"time"
)

func TestPMCOneRide(t *testing.T) {
	day := time.Date(2026, 9, 10, 18, 30, 0, 0, time.FixedZone("CEST", 2*3600))
	kCTL, kATL := 1-math.Exp(-1.0/42), 1-math.Exp(-1.0/7)
	got := PMC([]DayLoad{{Day: day, TSS: 100}}, day.AddDate(0, 0, -2), day.AddDate(0, 0, 10))
	if len(got) != 13 || got[0].Day != "2026-09-08" || got[2].Day != "2026-09-10" {
		t.Fatalf("%d days from %s", len(got), got[0].Day)
	}
	for i, d := range got[:2] {
		if d.CTL != 0 || d.ATL != 0 || d.TSB != 0 {
			t.Fatalf("day %d before the ride: %+v", i, d)
		}
	}
	ctl0, atl0 := 100*kCTL, 100*kATL
	for k := 0; k <= 10; k++ {
		d := got[2+k]
		ctl, atl := ctl0*math.Exp(-float64(k)/42), atl0*math.Exp(-float64(k)/7)
		// Form is yesterday's fitness less yesterday's fatigue: 0 on the day of the ride.
		tsb := 0.0
		if k > 0 {
			tsb = ctl0*math.Exp(-float64(k-1)/42) - atl0*math.Exp(-float64(k-1)/7)
		}
		ramp := ctl // nothing 7 days before
		if k >= 7 {
			ramp = ctl - ctl0*math.Exp(-float64(k-7)/42)
		}
		if !near(d.CTL, ctl, 0.005) || !near(d.ATL, atl, 0.005) || !near(d.TSB, tsb, 0.005) || !near(d.Ramp, ramp, 0.005) {
			t.Errorf("day %d: %+v, want CTL %.3f ATL %.3f TSB %.3f ramp %.3f", k, d, ctl, atl, tsb, ramp)
		}
	}
	if got[2].CTL != 2.35 || got[2].TSS != 100 {
		t.Errorf("the ride's day: %+v, CTL 100·(1 − e^(−1/42)) = 2.353", got[2])
	}
	// Loads before `from` still count: starting the day after, CTL has already decayed one day.
	later := PMC([]DayLoad{{Day: day, TSS: 100}}, day.AddDate(0, 0, 1), day.AddDate(0, 0, 1))
	if len(later) != 1 || !near(later[0].CTL, ctl0*math.Exp(-1.0/42), 0.005) || !near(later[0].TSB, ctl0-atl0, 0.005) {
		t.Errorf("from the day after: %+v", later)
	}
	// Two rides on a day add up; an empty range is empty.
	two := PMC([]DayLoad{{Day: day, TSS: 60}, {Day: day.Add(time.Hour), TSS: 40}}, day, day)
	if two[0].TSS != 100 || two[0].CTL != 2.35 {
		t.Errorf("two rides: %+v", two)
	}
	if len(PMC(nil, day, day.AddDate(0, 0, -1))) != 0 {
		t.Error("a backwards range has days")
	}
}
