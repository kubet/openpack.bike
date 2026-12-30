package store

import (
	"context"
	"path/filepath"
	"testing"
	"time"
)

// The most energy in a ride is its pedalled work (its analysis's: the power meter's or trainer's
// seconds), not the ride's own energy, which has the keyboard watts the game used in it: a half
// hour of 600 W on the keyboard made a 666 kJ "record" of a ride with 138 kJ pedalled.
func TestTheEnergyRecordIsPedalledWork(t *testing.T) {
	ctx := context.Background()
	s, err := Open(ctx, filepath.Join(t.TempDir(), "t.db"))
	if err != nil {
		t.Fatal(err)
	}
	defer s.Close()
	ana, _, _ := s.UserForEmail(ctx, "ana@example.com", "Ana")
	now := time.Now().UnixMilli()
	save := func(id string, at int64, kj float64, analysis string) {
		r, _, err := s.SaveRide(ctx, ana.ID, Ride{ClientID: id, RouteKey: "k", RouteName: "K", StartedAt: at, MovingS: 1800, DistanceM: 15000, EnergyKJ: kj}, []byte("fit"), 0, 0)
		if err != nil {
			t.Fatal(err)
		}
		if err := s.SaveAnalysis(ctx, r.ID, 8, 0, []byte("[]"), []byte(analysis)); err != nil {
			t.Fatal(err)
		}
	}
	save("half-keyboard", now-3600_000, 666, `{"summary":{"power":{"source":"estimated","kj":138}}}`)
	save("trainer", now-7200_000, 400, `{"summary":{"power":{"source":"measured","kj":400}}}`)
	save("keyboard", now-9000_000, 900, `{"summary":{"power":{"source":"keyboard","kj":900}}}`)
	r, err := s.RideRecord(ctx, ana.ID, "energy", 0, now)
	if err != nil {
		t.Fatal(err)
	}
	if r.ClientID != "trainer" || r.EnergyKJ != 400 {
		t.Fatalf("record %s at %v kJ, want the trainer ride's 400", r.ClientID, r.EnergyKJ)
	}
}
