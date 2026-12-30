package game

import "math"

// Bike is the bike everyone rides (src/shared/bikes.ts): one road bike, the same for every rider,
// so a ride is decided by the legs. What differs between riders' bikes is paint. BikeKg is the bike
// alone; what moves is the rider's weight plus it (SystemMass). DragCoef × FrontalArea ≈ 0.32 m²:
// a rider on the hoods.
type Bike struct {
	BikeKg   float64
	DragCoef float64
}

// TheBike is the one bike.
var TheBike = Bike{BikeKg: 8, DragCoef: 0.72}

// A rider's weight as rooms accept it (kg).
const (
	DefaultRiderKg = 75.0
	MinRiderKg     = 30.0
	MaxRiderKg     = 200.0
)

// RiderKg is a stated weight clamped to the accepted range, or the default when none was given.
func RiderKg(kg *float64) float64 {
	if kg == nil || math.IsNaN(*kg) || math.IsInf(*kg, 0) {
		return DefaultRiderKg
	}
	return math.Max(MinRiderKg, math.Min(MaxRiderKg, *kg))
}

// SystemMass is everything the rider moves: themselves and the bike.
func SystemMass(weightKg float64) float64 { return weightKg + TheBike.BikeKg }

// frontalArea of a road cyclist on the hoods (m²): the body's from its mass (Heil 2001, seat-tube
// 74°, trunk 35°) and the bike's 0.12 (Heil 2002); src/shared/bikes.ts.
func frontalArea(kg float64) float64 {
	return 0.00433*math.Pow(74, 0.172)*math.Pow(35, 0.0965)*math.Pow(math.Max(MinRiderKg, math.Min(MaxRiderKg, kg)), 0.762) + 0.12
}

// RiderCdA is a rider's drag area (m²): the bike's ≈ 0.32 at 75 kg, scaled with the frontal area
// their body mass gives (src/shared/bikes.ts riderCdA).
func RiderCdA(weightKg float64) float64 {
	return TheBike.DragCoef * FrontalArea * frontalArea(weightKg) / frontalArea(DefaultRiderKg)
}

// Keyboard (and gamepad) riders all ride as one rider (src/shared/bikes.ts): 75 kg with a 220 W
// threshold, whatever weight they entered. Their watts are the game's, so their weight is too:
// with fixed watts, a lighter stated weight would climb faster.
const (
	KeyboardRiderKg    = 75.0
	KeyboardThresholdW = 220.0
)
