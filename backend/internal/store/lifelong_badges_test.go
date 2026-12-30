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
)

// A rider of 40 rides and 1,200 km whose plan kept two of them (one on the keyboard, one on a
// trainer) when the badges began to count measured riding only (migrations 013 and 014): the badges
// keep the lifelong riding, less the keyboard ride still kept.
func TestBadgesKeepLifelongRiding(t *testing.T) {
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
		if v > 12 {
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
		`INSERT INTO totals (user_id, rides, moving_s, distance_m, climb_m, energy_kj) VALUES ('u1', 40, 144000, 1200000, 9000, 0)`,
		`INSERT INTO rides (user_id, id, client_id, route_key, route_name, started_at, moving_s, distance_m, climb_m, energy_kj, laps, fit_bytes, created_at) VALUES ('u1', 'r1', 'c1', 'k', 'K', 1, 3600, 30000, 300, 0, 1, 1, 1)`,
		`INSERT INTO rides (user_id, id, client_id, route_key, route_name, started_at, moving_s, distance_m, climb_m, energy_kj, laps, fit_bytes, created_at) VALUES ('u1', 'r2', 'c2', 'k', 'K', 2, 3600, 40000, 500, 0, 1, 1, 1)`,
		`INSERT INTO ride_analyses (ride_id, algo, analysis, made_at) VALUES ('r1', 6, '{"summary":{"power":{"source":"keyboard"}}}', 1)`,
		`INSERT INTO ride_analyses (ride_id, algo, analysis, made_at) VALUES ('r2', 6, '{"summary":{"power":{"source":"measured"}}}', 1)`,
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
	tot, err := s.Totals(ctx, "u1")
	if err != nil {
		t.Fatal(err)
	}
	if b := tot.Badge; b.Rides != 39 || b.DistanceM != 1_170_000 || b.ClimbM != 8700 || b.MovingS != 140400 {
		t.Fatalf("badge sums %+v", b)
	}
}

// A free rider adds an outdoor ride from last year three times (each copy past its 60 days, swept),
// then deletes a ride and adds it again: the totals and badges count each ride once.
func TestARideCountsOnce(t *testing.T) {
	ctx := context.Background()
	db, err := Open(ctx, filepath.Join(t.TempDir(), "r.db"))
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()
	u, _, _ := db.UserForEmail(ctx, "o@example.com", "O")
	old := Ride{ClientID: "outdoor-1-80000", RouteKey: "outdoor", RouteName: "Outdoor", StartedAt: time.Now().AddDate(-1, 0, 0).UnixMilli(), MovingS: 10800, DistanceM: 80000, ClimbM: 900, Measured: true}
	fit := make([]byte, 20)
	for i := 0; i < 3; i++ {
		if _, _, err := db.SaveRide(ctx, u.ID, old, fit, 60, 120); err != nil {
			t.Fatal(err)
		}
		db.SweepRides(ctx, time.Now())
	}
	today := Ride{ClientID: "r-today", RouteKey: "harbour_crit", RouteName: "Harbour Crit", StartedAt: time.Now().Add(-time.Hour).UnixMilli(), MovingS: 3600, DistanceM: 30000, ClimbM: 100, Measured: true}
	saved, _, err := db.SaveRide(ctx, u.ID, today, fit, 60, 120)
	if err != nil {
		t.Fatal(err)
	}
	if err := db.DeleteRide(ctx, u.ID, saved.ID); err != nil {
		t.Fatal(err)
	}
	if _, _, err := db.SaveRide(ctx, u.ID, today, fit, 60, 120); err != nil {
		t.Fatal(err)
	}
	tot, _ := db.Totals(ctx, u.ID)
	if tot.Rides != 2 || tot.DistanceM != 110_000 || tot.Badge.Rides != 2 || tot.Badge.DistanceM != 110_000 {
		t.Fatalf("totals %d rides %.0f m, badges %d rides %.0f m", tot.Rides, tot.DistanceM, tot.Badge.Rides, tot.Badge.DistanceM)
	}
}
