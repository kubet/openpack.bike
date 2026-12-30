package analysis

import (
	"encoding/json"
	"math"
	"strings"
	"testing"
)

// The energy budget of a ride integrated at 10 Hz with the game's physics, sampled at 1 Hz like the
// client, closes to within 0.1 % of the pedal work (0.004 % measured), and each sink is within
// 1.5 % of what the physics actually spent on it.
func TestEnergyBalanceOfSimulatedRide(t *testing.T) {
	s, truth := simulate(3600, true)
	// A 90 s pause after 20 minutes: the step over it covers one second of riding.
	for i := 1200; i < len(s.T); i++ {
		s.T[i] += 90000
	}
	a := Analyze(s, Options{})
	e := a.Energy
	t.Logf("energy %+v", e)
	if math.Abs(e.ResidualPct) > 0.1 {
		t.Errorf("residual %v %% of pedal work, want within 0.1 %%", e.ResidualPct)
	}
	kj := func(j float64) float64 { return j / 1000 }
	checks := []struct {
		name      string
		got, want float64
		tol       float64 // kJ
	}{
		{"pedal", e.Pedal, kj(truth.pedal), 0.01},
		{"aero", e.Aero, kj(truth.aero), 0.015 * kj(truth.aero)},
		{"draft saved", e.DraftSaved, kj(truth.draftSaved), 0.015 * kj(truth.draftSaved)},
		{"rolling", e.Rolling, kj(truth.rolling), 0.015 * kj(truth.rolling)},
		{"drivetrain", e.Drivetrain, kj(truth.pedal) * (1 - testMeta.Eta), 0.01},
		{"gravity (net)", e.GravityUp - e.GravityDown, kj(truth.gravity), 0.02},
		{"kinetic", e.Kinetic, kj(truth.kinetic), 0.01},
	}
	for _, c := range checks {
		if !near(c.got, c.want, c.tol) {
			t.Errorf("%s: %.3f kJ, the physics spent %.3f", c.name, c.got, c.want)
		}
	}
	// Net gravity work is m·g·Δalt.
	m := testMeta.WeightKg + testMeta.BikeKg
	if lift := m * gravity * (s.Alt[len(s.Alt)-1] - s.Alt[0]) / 1000; !near(e.GravityUp-e.GravityDown, lift, 0.02) {
		t.Errorf("gravity up − down %.3f kJ, m·g·Δalt %.3f", e.GravityUp-e.GravityDown, lift)
	}
	if e.GravityUp <= 0 || e.GravityDown <= 0 {
		t.Errorf("hills both ways expected: up %v, down %v", e.GravityUp, e.GravityDown)
	}
	// Drafting half the time (every other 2 minutes).
	if !near(e.DraftTimePct, 50, 1.5) || e.DraftShareOfAeroPct <= 0 {
		t.Errorf("draft time %v %%, share %v %%", e.DraftTimePct, e.DraftShareOfAeroPct)
	}

	// With no draft, nothing is saved by one.
	s, truth = simulate(1200, false)
	e = Analyze(s, Options{}).Energy
	if e.DraftSaved != 0 || e.DraftTimePct != 0 || e.DraftShareOfAeroPct != 0 || math.Abs(e.ResidualPct) > 0.1 {
		t.Errorf("no draft: %+v", e)
	}
}

// A keyboard ride has no physiology (no NP, zones, curve or W′ balance) but its energy is still
// accounted from the power the game used.
func TestKeyboardRide(t *testing.T) {
	s, truth := simulate(1800, true)
	s.Src = strings.Repeat("k", len(s.T))
	for i := range s.P {
		s.P[i] = math.NaN()
	}
	a := Analyze(s, Options{CP: 260, WPrime: 18000})
	p := a.Summary.Power
	if p.Source != "keyboard" || p.NP != 0 || p.IF != 0 || p.TSS != 0 || p.VI != 0 || p.Avg < 200 || p.KJ <= 0 {
		t.Fatalf("keyboard power %+v", p)
	}
	if a.Zones.Power != nil || a.Curve != nil || a.Efforts != nil || a.WBal != nil {
		t.Fatalf("physiology from keyboard power: zones %v, curve %d, efforts %d, wbal %v", a.Zones.Power, len(a.Curve), len(a.Efforts), a.WBal)
	}
	if a.Summary.HR == nil || a.Summary.HR.EF != 0 || a.Summary.HR.Decoupling != nil {
		t.Fatalf("heart rate is there but EF and decoupling need real power: %+v", a.Summary.HR)
	}
	if !near(a.Energy.Pedal, truth.pedal/1000, 0.01) || math.Abs(a.Energy.ResidualPct) > 0.1 {
		t.Fatalf("energy %+v", a.Energy)
	}
	b, err := json.Marshal(a)
	if err != nil {
		t.Fatal(err)
	}
	for _, key := range []string{`"np"`, `"tss"`, `"curve"`, `"efforts"`, `"wbal":{`} {
		if strings.Contains(string(b), key) {
			t.Errorf("keyboard analysis has %s", key)
		}
	}
	if a.Quality.PowerDropoutSeconds != 0 {
		t.Errorf("keyboard seconds counted as dropouts: %d", a.Quality.PowerDropoutSeconds)
	}
}
