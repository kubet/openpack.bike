// Package plans says what each kind of rider gets. Guests ride the free lobbies and keep nothing on
// the server; a free account keeps a rolling window of rides plus lifetime progress; paid keeps more.
package plans

// Plan is sent to the client as-is, so the app can explain limits in its own words.
type Plan struct {
	Tier string `json:"tier"`
	// Rides are kept this many days after they start (0: kept).
	RideDays int `json:"rideDays"`
	// At most this many rides are kept; saving another lets the oldest go (0: no limit).
	MaxRides int `json:"maxRides"`
	// Largest FIT file accepted for one ride. A one-hour ride at one sample a second is about 90 KB.
	MaxRideBytes int64 `json:"maxRideBytes"`
	// Friends plus open requests.
	MaxFriends int `json:"maxFriends"`
	// Your own kit and paint colours; without, the presets (every one of them, for everyone).
	CustomLooks bool `json:"customLooks"`
	// Ask your rides: questions in your own words, answered from your rides (api/ask.go).
	Ask bool `json:"ask"`
	// The live coach: as you ride, what to do now from your own power model (api/coach.go).
	Coach bool `json:"coach"`
}

var (
	Guest = Plan{Tier: "guest"}
	Free  = Plan{Tier: "free", RideDays: 60, MaxRides: 120, MaxRideBytes: 2 << 20, MaxFriends: 200}
	Paid  = Plan{Tier: "paid", RideDays: 0, MaxRides: 0, MaxRideBytes: 8 << 20, MaxFriends: 1000, CustomLooks: true, Ask: true, Coach: true}
)

// For returns the plan of an account tier ("free", "paid").
func For(tier string) Plan {
	if tier == "paid" {
		return Paid
	}
	return Free
}
