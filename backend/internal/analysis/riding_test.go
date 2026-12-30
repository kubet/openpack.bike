package analysis

import (
	"testing"
	"time"
)

// How a rider rides, from all their rides: the six weeks' rides and time, how hard by power zones
// (else heart-rate zones), cadence over moving time, power per heartbeat on rides of 20 minutes or
// more with measured power, against the six weeks before, and the highest heart rate seen.
func TestRidingFrom(t *testing.T) {
	now := time.Date(2026, 10, 5, 18, 0, 0, 0, time.UTC)
	day := func(n int) time.Time { return now.AddDate(0, 0, -n) }
	zones := func(secs ...int) []Zone {
		var z []Zone
		for i, s := range secs {
			z = append(z, Zone{Zone: i + 1, Seconds: s})
		}
		return z
	}
	rides := []RideFacts{
		// Power zones: 30 min easy, 5 steady, 2 hard; 80 rpm; NP 200 at 150 bpm.
		{At: day(2), Summary: Summary{MovingS: 2220, Power: Power{Source: "measured", NP: 200}, HR: &HR{Avg: 150, Max: 178}, Cadence: &Cadence{Avg: 80}},
			Zones: Zones{Power: zones(600, 1200, 200, 100, 120, 0, 0)}},
		// Heart-rate zones only (no FTP then): 20 easy, 10 steady; 90 rpm; keyboard power, so no EF.
		{At: day(10), Summary: Summary{MovingS: 1800, Power: Power{Source: "keyboard", Avg: 180}, HR: &HR{Avg: 140, Max: 170}, Cadence: &Cadence{Avg: 90}},
			Zones: Zones{HR: zones(600, 600, 300, 300, 0)}},
		// Five minutes: counted, too short for EF.
		{At: day(20), Summary: Summary{MovingS: 300, Power: Power{Source: "measured", NP: 260}, HR: &HR{Avg: 120, Max: 150}}},
		// Six weeks and more ago: its EF is the before; its heart rate the highest seen.
		{At: day(50), Summary: Summary{MovingS: 3600, Power: Power{Source: "measured", NP: 190}, HR: &HR{Avg: 150, Max: 185}}},
		// Older than both windows: only its heart rate counts.
		{At: day(120), Summary: Summary{MovingS: 3600, Power: Power{Source: "measured", NP: 150}, HR: &HR{Avg: 150, Max: 160}}},
	}
	r := RidingFrom(rides, now)
	if r.Rides != 3 || r.MovingS != 4320 || r.Cadence != 84 || r.EF != 1.33 || r.EFRides != 1 || r.EFBefore != 1.27 || r.HRSeen != 185 {
		t.Fatalf("riding %+v", r)
	}
	if m := r.Mix; m == nil || m.Easy != 3000 || m.Steady != 900 || m.Hard != 120 || m.From != "both" {
		t.Fatalf("mix %+v", r.Mix)
	}
	// No rides: nothing claimed.
	if e := RidingFrom(nil, now); e.Rides != 0 || e.Mix != nil || e.EF != 0 || e.Cadence != 0 {
		t.Fatalf("no rides %+v", e)
	}
}

// A ride with no FTP set carries a load all the same: against the model's FTP on power, else by
// heart rate against 90 % of the max the rider set; with neither, none.
func TestFallbackLoad(t *testing.T) {
	ride := Summary{MovingS: 3600, Power: Power{Source: "measured", NP: 200}, HR: &HR{Avg: 153}}
	if tss, from := FallbackLoad(ride, 250, 190); tss != 64 || from != "model" {
		t.Fatalf("power: %v %q", tss, from)
	}
	// An hour at 153 bpm against 171 (90 % of 190): 0.895² → 80.
	if tss, from := FallbackLoad(ride, 0, 190); tss != 80.1 || from != "hr" {
		t.Fatalf("heart: %v %q", tss, from)
	}
	keyboard := Summary{MovingS: 3600, Power: Power{Source: "keyboard", Avg: 300}}
	if tss, from := FallbackLoad(keyboard, 250, 190); tss != 0 || from != "" {
		t.Fatalf("keyboard: %v %q", tss, from)
	}
	if tss, _ := FallbackLoad(ride, 0, 0); tss != 0 {
		t.Fatalf("nothing known: %v", tss)
	}
}
