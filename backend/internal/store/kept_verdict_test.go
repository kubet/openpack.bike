package store

import (
	"context"
	"database/sql"
	"io/fs"
	"path/filepath"
	"sort"
	"strconv"
	"strings"
	"testing"
	"time"

	"openpack/backend/internal/progress"
)

// A ride judged measured by its seconds at 5 km, then saved without them at 500 km (a client that
// left them out; the server too busy to read them): the badges count the 5 km judged, and the ride
// is partial (not sent to the apps). Its seconds back, measured, count all of it; turned to the
// keyboard, none.
func TestAKeptVerdictCountsOnlyTheJudgedPart(t *testing.T) {
	ctx := context.Background()
	s, err := Open(ctx, filepath.Join(t.TempDir(), "t.db"))
	if err != nil {
		t.Fatal(err)
	}
	defer s.Close()
	ana, _, err := s.UserForEmail(ctx, "ana@example.com", "Ana")
	if err != nil {
		t.Fatal(err)
	}
	r := Ride{ClientID: "c1", RouteKey: "k", RouteName: "K", StartedAt: time.Now().UnixMilli(), MovingS: 600, DistanceM: 5000, ClimbM: 50, Measured: true}
	badge := func() (float64, int64) {
		tot, err := s.Totals(ctx, ana.ID)
		if err != nil {
			t.Fatal(err)
		}
		return tot.Badge.DistanceM, tot.Badge.Rides
	}
	if _, _, err := s.SaveRide(ctx, ana.ID, r, []byte("fit"), 0, 0); err != nil {
		t.Fatal(err)
	}
	grown := r
	grown.MovingS, grown.DistanceM, grown.ClimbM, grown.Measured, grown.KeepMeasured = 60000, 500000, 9000, false, true
	saved, _, err := s.SaveRide(ctx, ana.ID, grown, []byte("fit"), 0, 0)
	if err != nil {
		t.Fatal(err)
	}
	if d, n := badge(); !saved.Measured || !saved.Partial || d != 5000 || n != 1 {
		t.Fatalf("kept without its seconds: measured %v partial %v, badge %v m over %d rides; want 5000 m, 1", saved.Measured, saved.Partial, d, n)
	}
	if tot, _ := s.Totals(ctx, ana.ID); tot.DistanceM != 500000 {
		t.Fatalf("the totals hold %v m, want all 500 km", tot.DistanceM)
	}
	judged := grown
	judged.Measured, judged.KeepMeasured = true, false
	if saved, _, _ = s.SaveRide(ctx, ana.ID, judged, []byte("fit"), 0, 0); saved.Partial {
		t.Fatal("judged by its seconds, the ride isn't partial")
	}
	if d, n := badge(); d != 500000 || n != 1 {
		t.Fatalf("judged measured: badge %v m over %d rides, want 500 km, 1", d, n)
	}
	keyboard := judged
	keyboard.Measured = false
	s.SaveRide(ctx, ana.ID, keyboard, []byte("fit"), 0, 0)
	if d, n := badge(); d != 0 || n != 0 {
		t.Fatalf("turned to the keyboard: badge %v m over %d rides, want none", d, n)
	}
}

// A measured ride the totals held before the badge columns (migration 017) keeps its part when it
// is saved again without its seconds.
func TestAKeptVerdictKeepsARideCountedBefore(t *testing.T) {
	ctx := context.Background()
	path := filepath.Join(t.TempDir(), "old.db")
	db, err := sql.Open("sqlite", "file:"+path+"?_pragma=foreign_keys(1)")
	if err != nil {
		t.Fatal(err)
	}
	db.ExecContext(ctx, `CREATE TABLE schema_migrations (version INTEGER PRIMARY KEY, applied_at INTEGER NOT NULL)`)
	names, _ := fs.Glob(migrations, "migrations/*.sql")
	sort.Strings(names)
	for _, name := range names {
		base := strings.TrimPrefix(name, "migrations/")
		v, _ := strconv.Atoi(strings.SplitN(base, "_", 2)[0])
		if v > 16 {
			continue
		}
		body, _ := migrations.ReadFile(name)
		if _, err := db.ExecContext(ctx, string(body)); err != nil {
			t.Fatalf("%s: %v", base, err)
		}
		db.ExecContext(ctx, `INSERT INTO schema_migrations VALUES (?, 0)`, v)
	}
	for _, q := range []string{
		`INSERT INTO users (id, email, name, friend_code, created_at) VALUES ('u1', 'a@x', 'Ana', 'F1', 0)`,
		`INSERT INTO totals (user_id, rides, moving_s, distance_m, climb_m, energy_kj, badge_rides, badge_moving_s, badge_distance_m, badge_climb_m) VALUES ('u1', 1, 3600, 30000, 300, 0, 1, 3600, 30000, 300)`,
		`INSERT INTO rides (user_id, id, client_id, route_key, route_name, started_at, moving_s, distance_m, climb_m, energy_kj, laps, fit_bytes, created_at, measured) VALUES ('u1', 'r1', 'c1', 'k', 'K', 1, 3600, 30000, 300, 0, 1, 1, 1, 1)`,
		`INSERT INTO ride_ledger (user_id, client_id, moving_s, distance_m, climb_m, energy_kj, measured) VALUES ('u1', 'c1', 3600, 30000, 300, 0, 1)`,
	} {
		if _, err := db.ExecContext(ctx, q); err != nil {
			t.Fatalf("%s: %v", q, err)
		}
	}
	db.Close()
	s, err := Open(ctx, path)
	if err != nil {
		t.Fatal(err)
	}
	defer s.Close()
	again := Ride{ClientID: "c1", RouteKey: "k", RouteName: "K", StartedAt: 1, MovingS: 3600, DistanceM: 30000, ClimbM: 300, KeepMeasured: true}
	saved, _, err := s.SaveRide(ctx, "u1", again, []byte("fit"), 0, 0)
	if err != nil {
		t.Fatal(err)
	}
	tot, _ := s.Totals(ctx, "u1")
	if saved.Partial || tot.Badge.DistanceM != 30000 || tot.Badge.Rides != 1 {
		t.Fatalf("partial %v, badge %v m over %d rides, want the whole 30 km it held", saved.Partial, tot.Badge.DistanceM, tot.Badge.Rides)
	}
	// Its seconds then show the keyboard: the 30 km come back out.
	again.KeepMeasured = false
	s.SaveRide(ctx, "u1", again, []byte("fit"), 0, 0)
	if tot, _ = s.Totals(ctx, "u1"); tot.Badge.DistanceM != 0 || tot.Badge.Rides != 0 {
		t.Fatalf("on the keyboard: badge %v m over %d rides, want none", tot.Badge.DistanceM, tot.Badge.Rides)
	}
}

// A database at 020 (the badges took all of a measured ride, badge_moving_s its whole time): 021
// keeps that time as the time judged, so a measured ride saved again without its seconds is partial
// only past a tenth more, as before; a keyboard ride's is 0, and a fresh save with them sets it.
func TestJudgedTimeFromBeforeTheMeasuredPart(t *testing.T) {
	ctx := context.Background()
	path := filepath.Join(t.TempDir(), "at20.db")
	db, err := sql.Open("sqlite", "file:"+path+"?_pragma=foreign_keys(1)")
	if err != nil {
		t.Fatal(err)
	}
	db.ExecContext(ctx, `CREATE TABLE schema_migrations (version INTEGER PRIMARY KEY, applied_at INTEGER NOT NULL)`)
	names, _ := fs.Glob(migrations, "migrations/*.sql")
	sort.Strings(names)
	for _, name := range names {
		base := strings.TrimPrefix(name, "migrations/")
		v, _ := strconv.Atoi(strings.SplitN(base, "_", 2)[0])
		if v > 20 {
			continue
		}
		body, _ := migrations.ReadFile(name)
		if _, err := db.ExecContext(ctx, string(body)); err != nil {
			t.Fatalf("%s: %v", base, err)
		}
		db.ExecContext(ctx, `INSERT INTO schema_migrations VALUES (?, 0)`, v)
	}
	for _, q := range []string{
		`INSERT INTO users (id, email, name, friend_code, created_at) VALUES ('u1', 'a@x', 'Ana', 'F1', 0)`,
		`INSERT INTO totals (user_id, rides, moving_s, distance_m, climb_m, energy_kj, badge_rides, badge_moving_s, badge_distance_m, badge_climb_m) VALUES ('u1', 3, 8400, 70000, 700, 0, 2, 6600, 55000, 550)`,
		`INSERT INTO ride_ledger (user_id, client_id, moving_s, distance_m, climb_m, energy_kj, measured, badge_moving_s, badge_distance_m, badge_climb_m) VALUES
			('u1', 'c1', 3600, 30000, 300, 0, 1, 3600, 30000, 300), ('u1', 'c2', 1800, 15000, 150, 0, 0, 0, 0, 0), ('u1', 'c3', 3000, 25000, 250, 0, 1, 3000, 25000, 250)`,
	} {
		if _, err := db.ExecContext(ctx, q); err != nil {
			t.Fatalf("%s: %v", q, err)
		}
	}
	db.Close()
	s, err := Open(ctx, path)
	if err != nil {
		t.Fatal(err)
	}
	defer s.Close()
	judged := func(client string) (j int64) {
		t.Helper()
		if err := s.db.QueryRowContext(ctx, `SELECT judged_moving_s FROM ride_ledger WHERE user_id = 'u1' AND client_id = ?`, client).Scan(&j); err != nil {
			t.Fatal(err)
		}
		return j
	}
	if a, b, c := judged("c1"), judged("c2"), judged("c3"); a != 3600 || b != 0 || c != 3000 {
		t.Fatalf("judged after 021: c1 %d, c2 %d, c3 %d; want 3600, 0, 3000", a, b, c)
	}
	// c1 5 % longer without its seconds: sent; 13.9 % longer: partial. Its badges' part stays.
	kept := Ride{ClientID: "c1", RouteKey: "k", RouteName: "K", StartedAt: 1, MovingS: 3780, DistanceM: 31500, ClimbM: 315, KeepMeasured: true}
	if saved, _, err := s.SaveRide(ctx, "u1", kept, []byte("fit"), 0, 0); err != nil || saved.Partial || !saved.Measured {
		t.Fatalf("5 %% longer: partial %v measured %v (%v)", saved.Partial, saved.Measured, err)
	}
	kept.MovingS = 4100
	if saved, _, _ := s.SaveRide(ctx, "u1", kept, []byte("fit"), 0, 0); !saved.Partial {
		t.Fatal("13.9 % longer without its seconds isn't partial")
	}
	if tot, _ := s.Totals(ctx, "u1"); tot.Badge.MovingS != 6600 || tot.Badge.Rides != 2 || judged("c1") != 3600 {
		t.Fatalf("badge %+v, judged %d; want 6600 s over 2 rides, 3600", tot.Badge, judged("c1"))
	}
	// Its seconds back (90 % of its time on the trainer): judged whole, the badges take their part.
	back := kept
	back.KeepMeasured, back.Measured, back.Badge = false, true, &progress.Ridden{Rides: 1, MovingS: 3690, DistanceM: 30000, ClimbM: 200}
	if saved, _, _ := s.SaveRide(ctx, "u1", back, []byte("fit"), 0, 0); saved.Partial || judged("c1") != 4100 {
		t.Fatalf("judged by its seconds: partial %v, judged %d; want 4100", saved.Partial, judged("c1"))
	}
	if tot, _ := s.Totals(ctx, "u1"); tot.Badge.MovingS != 3000+3690 || tot.Badge.ClimbM != 450 {
		t.Fatalf("badge %+v, want 6690 s, 450 m", tot.Badge)
	}
}

// A row an older build wrote after 021 (rolled back, then forward: deploy/rollback.sh keeps the
// migrations): its judged time 0, the whole judged time in its badge part, as that build kept it. The
// ride's final save without its seconds, not grown, still goes to the rider's apps.
func TestARowAnOlderBuildWroteIsJudgedByItsWholePart(t *testing.T) {
	ctx := context.Background()
	s, err := Open(ctx, filepath.Join(t.TempDir(), "t.db"))
	if err != nil {
		t.Fatal(err)
	}
	defer s.Close()
	ana, _, err := s.UserForEmail(ctx, "ana@example.com", "Ana")
	if err != nil {
		t.Fatal(err)
	}
	r := Ride{ClientID: "rb", RouteKey: "k", RouteName: "K", StartedAt: time.Now().UnixMilli(), MovingS: 3000, DistanceM: 25000, ClimbM: 300, Measured: true}
	if _, _, err := s.SaveRide(ctx, ana.ID, r, []byte("fit"), 0, 0); err != nil {
		t.Fatal(err)
	}
	if _, err := s.db.ExecContext(ctx, `UPDATE ride_ledger SET judged_moving_s = 0 WHERE client_id = 'rb'`); err != nil {
		t.Fatal(err)
	}
	final := r
	final.Measured, final.KeepMeasured = false, true
	saved, _, err := s.SaveRide(ctx, ana.ID, final, []byte("fit"), 0, 0)
	if err != nil {
		t.Fatal(err)
	}
	if !saved.Measured || saved.Partial {
		t.Fatalf("final save without its seconds: measured %v partial %v; want measured, not partial", saved.Measured, saved.Partial)
	}
}
