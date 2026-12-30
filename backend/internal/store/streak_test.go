package store

import (
	"context"
	"database/sql"
	"fmt"
	"io/fs"
	"path/filepath"
	"sort"
	"strconv"
	"strings"
	"testing"
	"time"

	"openpack/backend/internal/progress"
)

// mondayNoon is noon UTC on the Monday of week w (progress.Week's numbering).
func mondayNoon(w int64) int64 { return (w*7*86400 - 3*86400 + 12*3600) * 1000 }

// Weeks 1–3 ridden, then week 5 in the game, then week 4's outdoor ride added on the Tuesday after:
// five weeks in a row (counting forward, the week-5 ride reset the streak to 1 and the late one
// left it there for good).
func TestALateRideMendsTheStreak(t *testing.T) {
	ctx := context.Background()
	s, err := Open(ctx, filepath.Join(t.TempDir(), "t.db"))
	if err != nil {
		t.Fatal(err)
	}
	defer s.Close()
	ana, _, _ := s.UserForEmail(ctx, "ana@example.com", "Ana")
	base := progress.Week(time.Now()) - 6
	for i, w := range []int64{1, 2, 3, 5, 4} {
		if _, _, err := s.SaveRide(ctx, ana.ID, Ride{ClientID: fmt.Sprintf("c%d", i), RouteKey: "k", RouteName: "K", StartedAt: mondayNoon(base + w), MovingS: 1800, DistanceM: 15000, Measured: true}, []byte("fit"), 0, 0); err != nil {
			t.Fatal(err)
		}
	}
	tot, _ := s.Totals(ctx, ana.ID)
	if tot.StreakWeeks != 5 || tot.BestStreak != 5 || tot.LastWeek != base+5 {
		t.Fatalf("streak %d (best %d, last week %d), want 5 weeks up to %d", tot.StreakWeeks, tot.BestStreak, tot.LastWeek, base+5)
	}
}

// A rider whose streak was counted before the weeks were kept (migration 018) rides on: the weeks
// the streak counted carry it (3 weeks, then the next: 4).
func TestAStreakCountedBeforeCarriesOn(t *testing.T) {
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
		if v > 17 {
			continue
		}
		body, _ := migrations.ReadFile(name)
		if _, err := db.ExecContext(ctx, string(body)); err != nil {
			t.Fatalf("%s: %v", base, err)
		}
		db.ExecContext(ctx, `INSERT INTO schema_migrations VALUES (?, 0)`, v)
	}
	last := progress.Week(time.Now()) - 1
	for _, q := range []string{
		`INSERT INTO users (id, email, name, friend_code, created_at) VALUES ('u1', 'a@x', 'Ana', 'F1', 0)`,
		fmt.Sprintf(`INSERT INTO totals (user_id, rides, moving_s, distance_m, climb_m, energy_kj, streak_weeks, best_streak, last_week, badge_rides) VALUES ('u1', 3, 5400, 45000, 0, 0, 3, 3, %d, 3)`, last),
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
	if _, _, err := s.SaveRide(ctx, "u1", Ride{ClientID: "next", RouteKey: "k", RouteName: "K", StartedAt: mondayNoon(last + 1), MovingS: 1800, DistanceM: 15000, Measured: true}, []byte("fit"), 0, 0); err != nil {
		t.Fatal(err)
	}
	if tot, _ := s.Totals(ctx, "u1"); tot.StreakWeeks != 4 || tot.BestStreak != 4 {
		t.Fatalf("streak %d (best %d), want 4", tot.StreakWeeks, tot.BestStreak)
	}
}
