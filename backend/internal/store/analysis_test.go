package store

import (
	"context"
	"errors"
	"fmt"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

func TestAnalysisGoesWithItsRideAndItsRider(t *testing.T) {
	ctx := context.Background()
	db, err := Open(ctx, filepath.Join(t.TempDir(), "a.db"))
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()
	ana, _, _ := db.UserForEmail(ctx, "ana@b.co", "Ana")
	ben, _, _ := db.UserForEmail(ctx, "ben@b.co", "Ben")
	start := time.Now().Add(-time.Hour).UnixMilli()
	ride, _, err := db.SaveRide(ctx, ana.ID, Ride{ClientID: "c1", RouteKey: "alpine_loop", RouteName: "Alpine", StartedAt: start, MovingS: 3600, DistanceM: 30000}, []byte("fit"), 0, 0)
	if err != nil {
		t.Fatal(err)
	}
	if err := db.SaveRideStream(ctx, ride.ID, 1, []byte("gz")); err != nil {
		t.Fatal(err)
	}
	if err := db.SaveAnalysis(ctx, ride.ID, 1, 87.5, []byte(`[{"s":1,"w":900}]`), []byte(`{"version":1}`)); err != nil {
		t.Fatal(err)
	}
	// Saved again as the ride goes on: replaced, not doubled.
	if err := db.SaveAnalysis(ctx, ride.ID, 1, 90, []byte(`[{"s":1,"w":950}]`), []byte(`{"version":1,"x":2}`)); err != nil {
		t.Fatal(err)
	}
	if data, v, err := db.RideStream(ctx, ana.ID, ride.ID); err != nil || string(data) != "gz" || v != 1 {
		t.Fatalf("stream = %q %d %v", data, v, err)
	}
	if doc, algo, err := db.RideAnalysis(ctx, ana.ID, ride.ID); err != nil || string(doc) != `{"version":1,"x":2}` || algo != 1 {
		t.Fatalf("analysis = %s %d %v", doc, algo, err)
	}
	loads, err := db.RideLoads(ctx, ana.ID, start-1)
	if err != nil || len(loads) != 1 || loads[0].TSS != 90 || string(loads[0].Curve) != `[{"s":1,"w":950}]` {
		t.Fatalf("loads = %+v %v", loads, err)
	}
	// Another rider sees none of it.
	if _, _, err := db.RideAnalysis(ctx, ben.ID, ride.ID); !errors.Is(err, ErrNotFound) {
		t.Fatalf("another rider's analysis: %v", err)
	}
	if _, _, err := db.RideStream(ctx, ben.ID, ride.ID); !errors.Is(err, ErrNotFound) {
		t.Fatalf("another rider's stream: %v", err)
	}
	// Deleting the ride deletes both.
	if err := db.DeleteRide(ctx, ana.ID, ride.ID); err != nil {
		t.Fatal(err)
	}
	var n int
	db.db.QueryRowContext(ctx, `SELECT (SELECT COUNT(*) FROM ride_streams) + (SELECT COUNT(*) FROM ride_analyses)`).Scan(&n)
	if n != 0 {
		t.Fatalf("%d stream/analysis rows outlived their ride", n)
	}
}

// The work pedalled is the analyses' measured kJ: a mixed ride's measured seconds count (its own
// energy counts the keyboard's too), a keyboard ride's don't.
func TestEnergySumsCountMeasuredWorkOnly(t *testing.T) {
	ctx := context.Background()
	db, err := Open(ctx, filepath.Join(t.TempDir(), "e.db"))
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()
	ana, _, _ := db.UserForEmail(ctx, "ana@example.com", "Ana")
	start := time.Now().Add(-time.Hour).UnixMilli()
	for i, c := range []struct {
		source string
		kj     float64
	}{{"measured", 500}, {"mixed", 300}, {"keyboard", 900}} {
		ride, _, err := db.SaveRide(ctx, ana.ID, Ride{ClientID: fmt.Sprintf("c%d", i), RouteKey: "alpine_loop", RouteName: "Alpine", StartedAt: start + int64(i), MovingS: 3600, DistanceM: 30000, EnergyKJ: 1000}, []byte("fit"), 0, 0)
		if err != nil {
			t.Fatal(err)
		}
		doc := fmt.Sprintf(`{"summary":{"power":{"source":%q,"kj":%v}}}`, c.source, c.kj)
		if err := db.SaveAnalysis(ctx, ride.ID, 7, 0, []byte("[]"), []byte(doc)); err != nil {
			t.Fatal(err)
		}
	}
	kj, n, err := db.EnergySums(ctx, ana.ID, 0, time.Now().UnixMilli())
	if err != nil || kj != 800 || n != 2 {
		t.Fatalf("pedalled %v kJ over %d rides (%v), want 800 over 2", kj, n, err)
	}
}

// A rider's own times on a timed climb: the fastest and the latest on a trainer or power meter, how
// many; keyboard times and other riders' aren't theirs here.
func TestSegmentHistory(t *testing.T) {
	ctx := context.Background()
	db, err := Open(ctx, filepath.Join(t.TempDir(), "s.db"))
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()
	ana, _, _ := db.UserForEmail(ctx, "ana@example.com", "Ana")
	ben, _, _ := db.UserForEmail(ctx, "ben@example.com", "Ben")
	w := func(v float64) *float64 { return &v }
	db.AddSegmentEffort(ctx, ana.ID, "alpine", "kom1", "trainer", 800000, 100, w(270), nil)
	db.AddSegmentEffort(ctx, ana.ID, "alpine", "kom1", "trainer", 760000, 200, w(285), nil)
	db.AddSegmentEffort(ctx, ana.ID, "alpine", "kom1", "trainer", 785000, 300, nil, nil)
	db.AddSegmentEffort(ctx, ana.ID, "alpine", "kom1", "kb", 500000, 400, nil, nil)
	db.AddSegmentEffort(ctx, ben.ID, "alpine", "kom1", "trainer", 600000, 500, w(330), nil)
	best, last, n, err := db.SegmentHistory(ctx, ana.ID, "alpine", "kom1")
	if err != nil || n != 3 || best.Ms != 760000 || *best.AvgW != 285 || last.At != 300 || last.AvgW != nil {
		t.Fatalf("history %+v %+v %d %v", best, last, n, err)
	}
	if _, _, n, err := db.SegmentHistory(ctx, ana.ID, "alpine", "kom2"); err != nil || n != 0 {
		t.Fatalf("none: %d %v", n, err)
	}
}

// The day's leaders (a room's jerseys) read the day's efforts by an index, not every effort ever
// ridden on the route.
func TestSegmentLeadersUseAnIndex(t *testing.T) {
	ctx := context.Background()
	db, err := Open(ctx, filepath.Join(t.TempDir(), "s.db"))
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()
	if plan := queryPlan(t, db, leadersSQL, "oval", 0); !strings.Contains(plan, "USING INDEX segment_efforts_recent (map=? AND cat=? AND at>?)") {
		t.Fatalf("plan %q", plan)
	}
}

// The all-time board reads its segment's efforts, not every segment's on the route (2,000 riders,
// 6 segments: 102 ms, now 50).
func TestSegmentBoardAllTimeUsesItsIndex(t *testing.T) {
	ctx := context.Background()
	db, err := Open(ctx, filepath.Join(t.TempDir(), "s.db"))
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()
	if plan := queryPlan(t, db, boardSQL(0), "oval", "kom", "trainer", 0, false, SoloDraftPct); !strings.Contains(plan, "USING INDEX segment_efforts_board (map=? AND segment=? AND cat=?)") {
		t.Fatalf("plan %q", plan)
	}
}

func queryPlan(t *testing.T, db *Store, query string, args ...any) string {
	rows, err := db.db.QueryContext(context.Background(), "EXPLAIN QUERY PLAN "+query, args...)
	if err != nil {
		t.Fatal(err)
	}
	defer rows.Close()
	var plan []string
	for rows.Next() {
		var id, parent, unused int
		var detail string
		if err := rows.Scan(&id, &parent, &unused, &detail); err != nil {
			t.Fatal(err)
		}
		plan = append(plan, detail)
	}
	return strings.Join(plan, "\n")
}

// Migration 019 keeps the loads of rides analysed before it, so the first sweep after it takes none
// of a rider's fitness: a ride let go at 60 days still gives its load, source, normalized power and
// seconds, and nothing else of it is kept.
func TestLoadsAnalysedBeforeAreKept(t *testing.T) {
	ctx := context.Background()
	path := filepath.Join(t.TempDir(), "t.db")
	s, err := Open(ctx, path)
	if err != nil {
		t.Fatal(err)
	}
	ana, _, _ := s.UserForEmail(ctx, "ana@example.com", "Ana")
	r, _, err := s.SaveRide(ctx, ana.ID, Ride{ClientID: "c1", RouteKey: "k", RouteName: "K", StartedAt: time.Now().Add(-70 * 24 * time.Hour).UnixMilli(), MovingS: 3600, DistanceM: 30000, Measured: true}, []byte("fit"), 60, 0)
	if err != nil {
		t.Fatal(err)
	}
	if err := s.SaveAnalysis(ctx, r.ID, 11, 100, []byte(`[{"s":1,"w":300}]`), []byte(`{"summary":{"movingS":3600,"power":{"source":"measured","np":250,"s":3540},"hr":{"avg":150}},"zones":{}}`)); err != nil {
		t.Fatal(err)
	}
	// As it was before migration 019.
	s.db.ExecContext(ctx, `DROP TABLE ride_loads`)
	s.db.ExecContext(ctx, `DELETE FROM schema_migrations WHERE version = 19`)
	s.Close()
	if s, err = Open(ctx, path); err != nil {
		t.Fatal(err)
	}
	defer s.Close()
	if n, err := s.SweepRides(ctx, time.Now()); err != nil || n != 1 {
		t.Fatalf("swept %d, %v", n, err)
	}
	loads, err := s.RideLoads(ctx, ana.ID, 0)
	if err != nil || len(loads) != 1 || loads[0].RideID != "kept:c1" || loads[0].TSS != 100 || loads[0].Source != "measured" || string(loads[0].Curve) != "[]" || loads[0].NP != 250 || loads[0].Seconds != 3540 {
		t.Fatalf("loads after the sweep: %+v, %v", loads, err)
	}
	if sums, err := s.RideSummaries(ctx, ana.ID); err != nil || len(sums) != 0 {
		t.Fatalf("summaries after the sweep: %+v, %v", sums, err)
	}
}
