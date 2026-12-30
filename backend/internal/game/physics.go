// Package game runs the multiplayer rooms: one per route, 20 steps a second, every rider (people and
// the pack's bots) moving along the route under the same physics the client predicts with.
//
// It is a line-for-line port of the TypeScript rooms (src/server/room.ts, pack.ts and the shared
// physics); testdata/room-trace.json.gz, written by bin/room-trace.ts, holds a ride the TypeScript room
// simulated, and the tests require this port to reproduce it. Change both together.
package game

import "math"

// Shared road-load model (src/shared/ridePhysics.ts). SI units.
const (
	Gravity           = 9.80665
	AirDensity        = 1.225
	RollingResistance = .004 // good road tyres on tarmac (Zwift's pavement value, FortiusANT's, FE-C's default)
	FrontalArea       = .45
	// DraftMaxShare: the most of the air drafting takes off (a line of wheels, 50%, and someone on the
	// rider's own wheel, 2% more); src/shared/ridePhysics.ts DRAFT_MAX_SHARE.
	DraftMaxShare        = 0.52
	DrivetrainEfficiency = .97
)

// AerodynamicForce is the air drag at speed into a headwind (negative: tailwind), in newtons.
func AerodynamicForce(speed, headwind, cdA float64) float64 {
	airspeed := speed + headwind
	return .5 * AirDensity * cdA * airspeed * math.Abs(airspeed)
}

// RoadLoadForce is gravity, rolling resistance (crr: the surface's) and air drag (less what a draft
// saves) opposing a rider.
func RoadLoadForce(speed, grade, mass, cdA, headwind, draftWatts, crr float64) float64 {
	normal := 1 / math.Sqrt(1+grade*grade)
	aero := AerodynamicForce(speed, headwind, cdA)
	drag := aero
	if aero > 0 {
		drag = math.Max(0, aero-math.Max(0, draftWatts)/math.Max(.5, speed))
	}
	return mass*Gravity*normal*(grade+crr) + drag
}

// HoldS: seconds a rider takes to match the speed it wants; SitGapM: the wheel gap a keyboard
// rider sits at (src/shared/ridePhysics.ts HOLD_S, SIT_GAP_M).
const (
	HoldS   = 1.5
	SitGapM = .6
)

// HoldPower is the power that takes a rider from speed to want in HoldS on this road: the rooms'
// integration inverted (src/shared/ridePhysics.ts holdPower).
func HoldPower(speed, want, grade, mass, cdA, headwind, draftWatts, crr float64) float64 {
	return math.Max(0, (RoadLoadForce(speed, grade, mass, cdA, headwind, draftWatts, crr)+mass*(want-speed)/HoldS)*math.Max(speed, .5)/DrivetrainEfficiency)
}

// SitInSpeed: the speed a keyboard rider closing on a wheel gap metres ahead along the road (riding
// at wheel) holds, settling SitGapM behind it (src/shared/ridePhysics.ts sitInSpeed).
func SitInSpeed(gap, wheel float64) float64 {
	return wheel + math.Max(-1, math.Min(1.2, .35*(gap-bikeLenM-SitGapM)))
}

// Keyboard attacks (src/shared/attack.ts): Shift rides above threshold on a finite reserve.
const (
	AttackMultiplier = 2.2
	ReserveJ         = 16000.0
	RecoveryS        = 35.0
	fadeJ            = 2500.0
)

// KeyboardAttack returns keyboard power for one step and the reserve after it.
func KeyboardAttack(pedal float64, attack bool, threshold, reserve, dt float64) (power, left float64) {
	p := pedal
	if math.IsNaN(p) || math.IsInf(p, 0) {
		p = 0
	}
	p = math.Max(0, math.Min(1, p))
	left = reserve
	if math.IsNaN(left) || math.IsInf(left, 0) {
		left = ReserveJ
	}
	left = math.Max(0, math.Min(ReserveJ, left))
	step := math.Max(0, math.Min(.25, dt))
	steady := p * threshold
	if attack && p > 0 {
		surge := p * threshold * (AttackMultiplier - 1) * math.Min(1, left/fadeJ)
		used := math.Min(left, surge*step)
		left -= used
		if step > 0 {
			return steady + used/step, left
		}
		return steady + surge, left
	}
	rate := (1 - .6*p) / RecoveryS
	left += (ReserveJ - left) * (1 - math.Exp(-rate*step))
	return steady, left
}

// RouteStation wraps a loop's station into [0, length) and clamps a point-to-point route's.
func RouteStation(s, length float64, closed bool) float64 {
	if math.IsNaN(s) || math.IsInf(s, 0) || !(length > 0) {
		return 0
	}
	if closed {
		return math.Mod(math.Mod(s, length)+length, length)
	}
	return math.Max(0, math.Min(length, s))
}

// jsRound is JavaScript's Math.round for the non-negative values rooms round (power, draft).
func jsRound(x float64) float64 { return math.Floor(x + .5) }
