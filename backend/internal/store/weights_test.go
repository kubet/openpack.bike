package store

import (
	"context"
	"path/filepath"
	"testing"
	"time"
)

func TestRaceWeightHoldsADropForAWeek(t *testing.T) {
	now := time.Date(2026, 10, 2, 12, 0, 0, 0, time.UTC)
	at := func(ago time.Duration) int64 { return now.Add(-ago).UnixMilli() }
	day := 24 * time.Hour
	cases := []struct {
		name string
		log  []WeightSet
		want float64
		ok   bool
	}{
		{"nothing logged", nil, 0, false},
		{"one weight", []WeightSet{{72, at(30 * day)}}, 72, true},
		{"a drop 2 days ago: the week's highest", []WeightSet{{80, at(30 * day)}, {75, at(2 * day)}}, 80, true},
		{"a drop 8 days ago: counts", []WeightSet{{80, at(30 * day)}, {75, at(8 * day)}}, 75, true},
		{"a rise counts at once", []WeightSet{{70, at(30 * day)}, {74, at(time.Minute)}}, 74, true},
		{"a typo put right within the hour never counts", []WeightSet{{72, at(30 * day)}, {172, at(2 * day)}, {72, at(2*day - 10*time.Minute)}}, 72, true},
		{"a weight held two hours does", []WeightSet{{72, at(30 * day)}, {78, at(2 * day)}, {72, at(2*day - 2*time.Hour)}}, 78, true},
		{"the current weight counts however new", []WeightSet{{90, at(time.Second)}}, 90, true},
	}
	for _, c := range cases {
		got, ok := RaceWeight(c.log, now)
		if got != c.want || ok != c.ok {
			t.Errorf("%s: got %v %v, want %v %v", c.name, got, ok, c.want, c.ok)
		}
	}
}

// The weight in the synced settings is logged when it changes (other changes leave it be), and a
// week's highest comes back for races.
func TestSettingsLogTheirWeight(t *testing.T) {
	ctx := context.Background()
	db, err := Open(ctx, filepath.Join(t.TempDir(), "w.db"))
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()
	u, _, err := db.UserForEmail(ctx, "ana@example.com", "Ana")
	if err != nil {
		t.Fatal(err)
	}
	version := int64(0)
	put := func(doc string) {
		if version, err = db.PutPreferences(ctx, u.ID, doc, version); err != nil {
			t.Fatal(err)
		}
	}
	put(`{"op:weight":"72","op:pack":"steady"}`)
	put(`{"op:weight":"72","op:pack":"strong"}`)
	put(`{"op:weight":"68.5"}`)
	put(`{"op:weight":"oops"}`)
	put(`{"op:pack":"off"}`)
	log, err := db.WeightLog(ctx, u.ID, time.Now())
	if err != nil {
		t.Fatal(err)
	}
	if len(log) != 2 || log[0].Kg != 72 || log[1].Kg != 68.5 {
		t.Fatalf("log %+v, want 72 then 68.5", log)
	}
	// Just set: 68.5 is the current weight, and 72 stood for a moment only (a change, not a typo
	// held an hour), so the race weight is the current one.
	if kg, ok := RaceWeight(log, time.Now()); !ok || kg != 68.5 {
		t.Fatalf("race weight %v %v", kg, ok)
	}
	// An hour on: still the current weight (72 stood under an hour).
	if kg, _ := RaceWeight(log, time.Now().Add(time.Hour)); kg != 68.5 {
		t.Fatalf("race weight an hour on %v", kg)
	}
}
