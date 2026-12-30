package store

import (
	"context"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

// The coach's history of a climb reads the rider's own efforts by an index (3 million efforts: 280 to
// 475 ms a climb on the board's index, every rider's efforts on it filtered; 1 ms on the rider's).
func TestSegmentHistoryUsesTheRidersIndex(t *testing.T) {
	ctx := context.Background()
	db, err := Open(ctx, filepath.Join(t.TempDir(), "s.db"))
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()
	for _, q := range []string{"SELECT COUNT(*) " + segmentHistorySQL, "SELECT ms, avg_w, at " + segmentHistorySQL + " ORDER BY ms, at LIMIT 1", "SELECT ms, avg_w, at " + segmentHistorySQL + " ORDER BY at DESC LIMIT 1"} {
		if plan := queryPlan(t, db, q, "u", "oval", "kom"); !strings.Contains(plan, "segment_efforts_mine (user_id=? AND map=? AND segment=? AND cat=?)") {
			t.Fatalf("%s: plan %q", q, plan)
		}
	}
}

// The start's list of analyses to make again reads the old ones by an index and the streams with
// none, not every ride (285,000 rides: 10 s at every start, now 0.15 s), and lists the same rides.
func TestOutdatedAnalysesByIndex(t *testing.T) {
	ctx := context.Background()
	db, err := Open(ctx, filepath.Join(t.TempDir(), "a.db"))
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()
	if plan := queryPlan(t, db, outdatedSQL, 5); strings.Contains(plan, "SCAN r") || !strings.Contains(plan, "ride_analyses_algo (algo<?)") {
		t.Fatalf("plan %q", plan)
	}
	ana, _, _ := db.UserForEmail(ctx, "ana@b.co", "Ana")
	start := time.Now().Add(-time.Hour).UnixMilli()
	ride := func(client string, at int64, stream bool, algo int) string {
		r, _, err := db.SaveRide(ctx, ana.ID, Ride{ClientID: client, RouteKey: "alpine_loop", RouteName: "Alpine", StartedAt: start + at, MovingS: 600, DistanceM: 5000}, []byte("fit"), 0, 0)
		if err != nil {
			t.Fatal(err)
		}
		if stream {
			if err := db.SaveRideStream(ctx, r.ID, 1, []byte("s")); err != nil {
				t.Fatal(err)
			}
		}
		if algo > 0 {
			if err := db.SaveAnalysis(ctx, r.ID, algo, 10, []byte("[]"), []byte(`{}`)); err != nil {
				t.Fatal(err)
			}
		}
		return r.ID
	}
	none := ride("none", 3, true, 0)
	old := ride("old", 1, true, 4)
	ride("current", 2, true, 5)
	ride("no-stream", 0, false, 0)
	list, err := db.OutdatedAnalyses(ctx, 5)
	if err != nil || len(list) != 2 || list[0].RideID != old || list[1].RideID != none || list[0].UserID != ana.ID {
		t.Fatalf("list %+v %v", list, err)
	}
}

// A ride's power source for the fitness comes from its kept load (019), not from each 50 KB analysis
// (1,050 analysed rides: 237 ms, now 22); a ride with no kept load still has its analysis's.
func TestRideLoadsSourceFromTheKeptLoad(t *testing.T) {
	ctx := context.Background()
	db, err := Open(ctx, filepath.Join(t.TempDir(), "l.db"))
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()
	ana, _, _ := db.UserForEmail(ctx, "ana@b.co", "Ana")
	start := time.Now().Add(-time.Hour).UnixMilli()
	for i, client := range []string{"kept", "lost"} {
		r, _, err := db.SaveRide(ctx, ana.ID, Ride{ClientID: client, RouteKey: "alpine_loop", RouteName: "Alpine", StartedAt: start + int64(i), MovingS: 600, DistanceM: 5000}, []byte("fit"), 0, 0)
		if err != nil {
			t.Fatal(err)
		}
		if err := db.SaveAnalysis(ctx, r.ID, 12, 10, []byte("[]"), []byte(`{"summary":{"power":{"source":"measured"}}}`)); err != nil {
			t.Fatal(err)
		}
	}
	// (Marked, to tell where the source was read; the other's kept load gone.)
	if _, err := db.db.ExecContext(ctx, `UPDATE ride_loads SET source = 'from-load' WHERE client_id = 'kept'`); err != nil {
		t.Fatal(err)
	}
	if _, err := db.db.ExecContext(ctx, `DELETE FROM ride_loads WHERE client_id = 'lost'`); err != nil {
		t.Fatal(err)
	}
	loads, err := db.RideLoads(ctx, ana.ID, 0)
	if err != nil || len(loads) != 2 || loads[0].Source != "from-load" || loads[1].Source != "measured" {
		t.Fatalf("loads %+v %v", loads, err)
	}
}
