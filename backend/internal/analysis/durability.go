package analysis

import "sort"

// Durability is how well a rider holds power late in a ride: their best 5 and 20 minutes once
// they have done 10 and 20 kJ of work per kilogram, against their best from the start. Fresh
// power profiles miss it, and it is what separates riders late in long events (Maunder et al.
// 2021; in the field, best efforts are binned by the work done before them: Leo et al. 2022,
// Mateo-March et al. 2022, Spragg et al. 2023). Only efforts ridden count: a ride that never went
// hard late shows what was ridden, not what was possible.
type DurabilityPoint struct {
	After int     `json:"after"` // kJ/kg done before the window starts (0: from the start)
	S     int     `json:"s"`
	W     float64 `json:"w"`
}

// DurabilityAfter are the thresholds (kJ/kg) and DurabilityS the durations (s).
var (
	DurabilityAfter = []int{0, 10, 20}
	DurabilityS     = []int{300, 1200}
)

// durability is the ride's best power at each duration from each threshold it reached. The work
// before a sample is the sum of the power before it (each sample a second ridden; pauses add none).
func (r *ride) durability(m meanMax) []DurabilityPoint {
	kg := r.Meta.WeightKg
	if kg <= 0 {
		return nil
	}
	var out []DurabilityPoint
	for _, after := range DurabilityAfter {
		need := float64(after) * 1000 * kg
		from := sort.Search(r.n+1, func(i int) bool { return m.pre[i] >= need })
		for _, s := range DurabilityS {
			if w, _, ok := m.bestFrom(s, from); ok {
				out = append(out, DurabilityPoint{After: after, S: s, W: round(w, 1)})
			}
		}
	}
	return out
}

// RideDurability is one ride's points, with the ride.
type RideDurability struct {
	Ride   string
	At     int64 // ride start, Unix ms
	Points []DurabilityPoint
}

// DurabilityBest is the rider's best at a duration from a threshold, and the ride it came from.
type DurabilityBest struct {
	After int     `json:"after"`
	S     int     `json:"s"`
	W     float64 `json:"w"`
	Ride  string  `json:"ride"`
	At    int64   `json:"at"`
}

// DurabilityProfile is the rider's bests across rides, and how many rides reached each threshold
// (a 5-minute window from it).
type DurabilityProfile struct {
	Best    []DurabilityBest `json:"best"`
	Reached map[int]int      `json:"reached"`
}

// BestDurability is the profile from the rides' points: the highest at each threshold and
// duration (the earliest ride on a tie).
func BestDurability(rides []RideDurability) DurabilityProfile {
	out := DurabilityProfile{Best: []DurabilityBest{}, Reached: map[int]int{}}
	best := map[[2]int]DurabilityBest{}
	for _, r := range rides {
		for _, p := range r.Points {
			k := [2]int{p.After, p.S}
			if b, ok := best[k]; !ok || p.W > b.W || (p.W == b.W && r.At < b.At) {
				best[k] = DurabilityBest{After: p.After, S: p.S, W: p.W, Ride: r.Ride, At: r.At}
			}
			if p.S == DurabilityS[0] && p.After > 0 {
				out.Reached[p.After]++
			}
		}
	}
	for _, after := range DurabilityAfter {
		for _, s := range DurabilityS {
			if b, ok := best[[2]int{after, s}]; ok {
				out.Best = append(out.Best, b)
			}
		}
	}
	return out
}
