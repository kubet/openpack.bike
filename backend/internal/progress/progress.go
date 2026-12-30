// Package progress turns a rider's lifetime totals into levels and badges. Climbing earns as much
// as distance (riders called XP that only counts kilometres a reason to avoid hills), and the level
// thresholds are fixed: they never move under a rider.
package progress

import (
	"math"
	"time"
)

// XPPerKm and XPPerClimbMetre: 10 km on the flat and a 100 m climb are worth about the same.
const (
	XPPerKm         = 10.0
	XPPerClimbMetre = 1.0
	MaxLevel        = 50
)

// Totals is what progress is computed from.
type Totals struct {
	Rides       int64
	MovingS     int64
	DistanceM   float64
	ClimbM      float64
	StreakWeeks int64
	BestStreak  int64
	// RouteXP: the XP of the routes ridden whole (RouteXP, once each, as kept when earned).
	RouteXP int64
	// Measured: the same sums over the rides pedalled on a trainer or power meter, or outdoors, of
	// their seconds so pedalled: what the badges count (keyboard riding is play; it still earns XP
	// and keeps a streak).
	Measured Ridden
}

// Ridden sums some of a rider's rides.
type Ridden struct {
	Rides     int64
	MovingS   int64
	DistanceM float64
	ClimbM    float64
}

type Badge struct {
	ID     string `json:"id"`
	Name   string `json:"name"`
	Detail string `json:"detail"`
	Earned bool   `json:"earned"`
}

type Progress struct {
	XP          int64   `json:"xp"`
	Level       int     `json:"level"`
	LevelXP     int64   `json:"levelXp"`     // XP where this level began
	NextLevelXP int64   `json:"nextLevelXp"` // XP of the next level (0 at the top)
	StreakWeeks int64   `json:"streakWeeks"`
	BestStreak  int64   `json:"bestStreak"`
	Badges      []Badge `json:"badges"`
}

// LevelXP is the XP a level starts at: level 2 at 250 XP, level 10 about 7,900, 50 about 170,000
// (a few thousand kilometres with their climbing).
func LevelXP(level int) int64 {
	if level <= 1 {
		return 0
	}
	return int64(math.Round(250 * math.Pow(float64(level-1), 1.7)))
}

func XP(t Totals) int64 {
	return int64(t.DistanceM/1000*XPPerKm+t.ClimbM*XPPerClimbMetre) + t.RouteXP
}

// RouteXP: a catalog route ridden whole the first time earns its kilometres and climbing again
// (Zwift's route badges double a new route's XP so), on top of what riding it earned.
func RouteXP(lengthM, climbM float64) int64 {
	return int64(math.Round(lengthM/1000*XPPerKm + climbM*XPPerClimbMetre))
}

func Compute(t Totals) Progress {
	xp, level := XP(t), 1
	for level < MaxLevel && xp >= LevelXP(level+1) {
		level++
	}
	next := int64(0)
	if level < MaxLevel {
		next = LevelXP(level + 1)
	}
	m := t.Measured
	km, hours := m.DistanceM/1000, float64(m.MovingS)/3600
	badges := []Badge{
		{"first-ride", "First ride", "Finish a ride on a trainer or outdoors", m.Rides >= 1},
		{"rides-10", "Regular", "10 rides on a trainer or outdoors", m.Rides >= 10},
		{"rides-100", "Century of rides", "100 rides on a trainer or outdoors", m.Rides >= 100},
		{"km-100", "100 km", "Ride 100 km on a trainer or outdoors", km >= 100},
		{"km-1000", "1,000 km", "Ride 1,000 km on a trainer or outdoors", km >= 1000},
		{"km-10000", "10,000 km", "Ride 10,000 km on a trainer or outdoors", km >= 10000},
		{"climb-1000", "Climber", "Climb 1,000 m on a trainer or outdoors", m.ClimbM >= 1000},
		{"everest", "Everest", "Climb 8,848 m on a trainer or outdoors", m.ClimbM >= 8848},
		{"climb-50000", "Mountain goat", "Climb 50,000 m on a trainer or outdoors", m.ClimbM >= 50000},
		{"hours-10", "10 hours", "10 hours on a trainer or outdoors", hours >= 10},
		{"hours-100", "100 hours", "100 hours on a trainer or outdoors", hours >= 100},
		{"streak-4", "Four weeks", "Ride 4 weeks in a row", t.BestStreak >= 4},
		{"streak-12", "Twelve weeks", "Ride 12 weeks in a row", t.BestStreak >= 12},
	}
	return Progress{XP: xp, Level: level, LevelXP: LevelXP(level), NextLevelXP: next, StreakWeeks: t.StreakWeeks, BestStreak: t.BestStreak, Badges: badges}
}

// Streaks reads a rider's weeks ridden (each once, in order): the run of weeks up to the last of
// them, that last week, and the longest run.
func Streaks(weeks []int64) (current, last, best int64) {
	for i, w := range weeks {
		if i > 0 && w == weeks[i-1]+1 {
			current++
		} else {
			current = 1
		}
		best = max(best, current)
	}
	if len(weeks) == 0 {
		return 0, 0, 0
	}
	return current, weeks[len(weeks)-1], best
}

// Week numbers a moment by its Monday-to-Sunday week (UTC), for streaks.
func Week(t time.Time) int64 {
	// 1970-01-01 was a Thursday: shift so weeks start on Monday.
	return int64(math.Floor(float64(t.Unix()+3*86400) / (7 * 86400)))
}

// CurrentStreak is the streak as of now: a streak whose last week is over a week ago has ended.
func CurrentStreak(streak, lastWeek int64, now time.Time) int64 {
	if Week(now)-lastWeek > 1 {
		return 0
	}
	return streak
}
