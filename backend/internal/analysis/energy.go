package analysis

import "math"

// Energy is where the rider's work went, in kJ, by the game's road-load physics. The sinks plus the
// change in kinetic energy should come back to the pedal work; Residual is what doesn't (from
// sampling at one second, braking and anything else the model leaves out).
type Energy struct {
	Pedal       float64 `json:"pedal"`
	Drivetrain  float64 `json:"drivetrain"`
	Aero        float64 `json:"aero"`       // air drag paid, net of drafting
	DraftSaved  float64 `json:"draftSaved"` // air drag drafting took off
	Rolling     float64 `json:"rolling"`
	GravityUp   float64 `json:"gravityUp"`   // work lifting rider and bike
	GravityDown float64 `json:"gravityDown"` // energy gravity gave back going down (positive)
	Kinetic     float64 `json:"kinetic"`     // net change in kinetic energy
	Residual    float64 `json:"residual"`
	ResidualPct float64 `json:"residualPct"` // of pedal work
	// Share of moving time spent in a draft (saving over 1 W), and drafting's share of the air drag.
	DraftTimePct        float64 `json:"draftTimePct"`
	DraftShareOfAeroPct float64 `json:"draftShareOfAeroPct"`
}

// energy integrates each step between samples. With m the system mass, v̄ = Δd/Δt and P the power
// the physics used (sp, so keyboard rides count too):
//
//	pedal = P·Δt, drivetrain = P·(1−η)·Δt, gravity = m·g·Δalt (as ridden: ownHeights), rolling = m·g·cosθ·Crr·Δd,
//	air = ½·ρ·CdA·(v̄+w)²·Δd, of which drafting saves min(draft·Δt, air), kinetic = ½·m·Δ(v²).
//
// A tailwind faster than the rider pushes, as in the game: that air counts as negative drag.
func (r *ride) energy() Energy {
	var e Energy
	m, eta := r.mass, r.Meta.Eta
	k := 0.5 * r.Meta.Rho * r.Meta.CdA
	var drafting, moving float64
	for i := 1; i < r.n; i++ {
		dt, dd := r.dt[i], r.D[i]-r.D[i-1]
		p := r.SP[i]
		e.Pedal += p * dt
		e.Drivetrain += p * (1 - eta) * dt
		if lift := m * gravity * (r.ridden[i] - r.ridden[i-1]); lift > 0 {
			e.GravityUp += lift
		} else {
			e.GravityDown -= lift
		}
		grade, crr := (r.Grade[i]+r.Grade[i-1])/2, (r.Crr[i]+r.Crr[i-1])/2
		e.Rolling += m * gravity * crr * dd / math.Sqrt(1+grade*grade)
		air := dd/dt + (r.Wind[i]+r.Wind[i-1])/2
		drag := k * air * math.Abs(air) * dd
		if air > 0 {
			saved := min(r.Draft[i]*dt, drag)
			drag -= saved
			e.DraftSaved += saved
		}
		e.Aero += drag
		e.Kinetic += 0.5 * m * (r.V[i]*r.V[i] - r.V[i-1]*r.V[i-1])
		if dd > 0 {
			moving += dt
			if r.Draft[i] > 1 {
				drafting += dt
			}
		}
	}
	e.Residual = e.Pedal - (e.Drivetrain + e.Aero + e.Rolling + e.GravityUp - e.GravityDown + e.Kinetic)
	if e.Pedal > 0 {
		e.ResidualPct = round(e.Residual/e.Pedal*100, 2)
	}
	if moving > 0 {
		e.DraftTimePct = round(drafting/moving*100, 1)
	}
	if paid := e.Aero + e.DraftSaved; paid > 0 {
		e.DraftShareOfAeroPct = round(e.DraftSaved/paid*100, 1)
	}
	for _, x := range []*float64{&e.Pedal, &e.Drivetrain, &e.Aero, &e.DraftSaved, &e.Rolling, &e.GravityUp, &e.GravityDown, &e.Kinetic, &e.Residual} {
		*x = round(*x/1000, 2)
	}
	return e
}
