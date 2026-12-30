package progress

import (
	"testing"
	"time"
)

func TestClimbingEarnsLikeDistanceAndLevelsNeverMove(t *testing.T) {
	flat, climb := XP(Totals{DistanceM: 10000}), XP(Totals{DistanceM: 1000, ClimbM: 90})
	if flat != 100 || climb != 100 {
		t.Fatalf("10 km flat = %d XP, 1 km climbing 90 m = %d XP; both should be 100", flat, climb)
	}
	if LevelXP(2) != 250 || LevelXP(1) != 0 {
		t.Fatalf("level 2 at %d", LevelXP(2))
	}
	for l := 2; l <= MaxLevel; l++ {
		if LevelXP(l) <= LevelXP(l-1) {
			t.Fatalf("level %d starts at %d, not above level %d", l, LevelXP(l), l-1)
		}
	}
	ridden := Ridden{Rides: 12, DistanceM: 120_000, ClimbM: 9000, MovingS: 11 * 3600}
	p := Compute(Totals{Rides: 12, DistanceM: 120_000, ClimbM: 9000, MovingS: 11 * 3600, BestStreak: 4, Measured: ridden})
	if p.XP != 1200+9000 || p.Level < 5 || p.NextLevelXP <= p.XP || p.LevelXP > p.XP {
		t.Fatalf("progress %+v", p)
	}
	earned := map[string]bool{}
	for _, b := range p.Badges {
		earned[b.ID] = b.Earned
	}
	if !earned["everest"] || !earned["rides-10"] || !earned["km-100"] || earned["km-1000"] || !earned["streak-4"] || !earned["hours-10"] {
		t.Fatalf("badges %+v", earned)
	}
	// The same riding on the keyboard: its XP, no badge for it (the streak is the rider's).
	play := Compute(Totals{Rides: 12, DistanceM: 120_000, ClimbM: 9000, MovingS: 11 * 3600, BestStreak: 4})
	for _, b := range play.Badges {
		if b.Earned != (b.ID == "streak-4") {
			t.Fatalf("keyboard riding: badge %s earned %v", b.ID, b.Earned)
		}
	}
	if play.XP != p.XP {
		t.Fatalf("keyboard XP %d, measured %d", play.XP, p.XP)
	}
	top := Compute(Totals{DistanceM: 1e9})
	if top.Level != MaxLevel || top.NextLevelXP != 0 {
		t.Fatalf("top %+v", top)
	}
}

func TestWeeksStartOnMonday(t *testing.T) {
	sun := time.Date(2026, 9, 27, 23, 0, 0, 0, time.UTC)
	mon := time.Date(2026, 9, 28, 1, 0, 0, 0, time.UTC)
	if Week(mon)-Week(sun) != 1 {
		t.Fatal("Sunday and the next Monday are in the same week")
	}
	if CurrentStreak(3, Week(sun), mon) != 3 || CurrentStreak(3, Week(sun), mon.Add(8*24*time.Hour)) != 0 {
		t.Fatal("streak ending wrong")
	}
}

// A route ridden whole earns its kilometres and climbing again, once, on top of what riding it
// earned: Tour of the Peaks (167 km, 2,242 m) is worth 3,912 more, Harbour Crit 42.
func TestARouteBadgeEarnsTheRouteAgain(t *testing.T) {
	if got := RouteXP(167_000, 2242); got != 3912 {
		t.Fatalf("Tour of the Peaks = %d", got)
	}
	if got := RouteXP(3157, 10); got != 42 {
		t.Fatalf("Harbour Crit = %d", got)
	}
	ridden := Totals{DistanceM: 3157, ClimbM: 10}
	if XP(ridden) != 41 || XP(Totals{DistanceM: 3157, ClimbM: 10, RouteXP: 42}) != 83 {
		t.Fatalf("XP %d → %d", XP(ridden), XP(Totals{DistanceM: 3157, ClimbM: 10, RouteXP: 42}))
	}
}

func TestStreaksReadFromTheWeeksRidden(t *testing.T) {
	for _, c := range []struct {
		weeks               []int64
		current, last, best int64
	}{
		{[]int64{1, 2, 3, 5}, 1, 5, 3},
		{[]int64{1, 2, 3, 4, 5}, 5, 5, 5},
		{[]int64{7}, 1, 7, 1},
		{nil, 0, 0, 0},
	} {
		if c2, l, b := Streaks(c.weeks); c2 != c.current || l != c.last || b != c.best {
			t.Errorf("%v: %d %d %d, want %d %d %d", c.weeks, c2, l, b, c.current, c.last, c.best)
		}
	}
}
