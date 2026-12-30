package api

import (
	"testing"
	"time"

	"openpack/backend/internal/jev"
)

// "This year" asked in summer (CEST) starts at midnight of 1 January in winter time (CET, UTC+1):
// with the zone's name, not today's offset (which would start it an hour early).
func TestAskWindowsKeepTheZonesOwnTime(t *testing.T) {
	now := time.Date(2026, 8, 10, 12, 0, 0, 0, time.UTC)
	since, _ := askWindow("year", now, riderZone("Europe/Belgrade", 120))
	if want := time.Date(2025, 12, 31, 23, 0, 0, 0, time.UTC).UnixMilli(); since != want {
		t.Fatalf("this year from %v, want %v", time.UnixMilli(since).UTC(), time.UnixMilli(want).UTC())
	}
	// No name (or one this server doesn't know): today's offset, as before.
	since, _ = askWindow("year", now, riderZone("Nowhere/Atlantis", 120))
	if want := time.Date(2025, 12, 31, 22, 0, 0, 0, time.UTC).UnixMilli(); since != want {
		t.Fatalf("by offset: %v", time.UnixMilli(since).UTC())
	}
	if riderZone("../../etc/passwd", 0).String() != "" || riderZone("", 9999).String() != "" {
		t.Fatal("a bad name or offset isn't UTC")
	}
}

// Calendar periods: this week from Monday, last month and last year whole, since a year to now.
func TestAskCalendarWindows(t *testing.T) {
	loc := riderZone("Europe/Belgrade", 120)
	now := time.Date(2026, 10, 7, 10, 0, 0, 0, loc) // a Wednesday
	day := func(y int, m time.Month, d int) int64 { return time.Date(y, m, d, 0, 0, 0, 0, loc).UnixMilli() }
	for _, c := range []struct {
		window       string
		since, until int64
	}{
		{"week", day(2026, 10, 5), now.UnixMilli() + 1},
		{"lastMonth", day(2026, 9, 1), day(2026, 10, 1)},
		{"lastYear", day(2025, 1, 1), day(2026, 1, 1)},
		{"since2025", day(2025, 1, 1), now.UnixMilli() + 1},
		{"2025", day(2025, 1, 1), day(2026, 1, 1)},
	} {
		if since, until := askWindow(c.window, now, loc); since != c.since || until != c.until {
			t.Fatalf("%s: %v–%v, want %v–%v", c.window, time.UnixMilli(since).In(loc), time.UnixMilli(until).In(loc), time.UnixMilli(c.since).In(loc), time.UnixMilli(c.until).In(loc))
		}
	}
	// On a Monday, this week starts today.
	if since, _ := askWindow("week", time.Date(2026, 10, 5, 8, 0, 0, 0, loc), loc); since != day(2026, 10, 5) {
		t.Fatalf("Monday: %v", time.UnixMilli(since).In(loc))
	}
	if q, _ := readQuery("total distance since 2025", map[string]jev.Answer{"kind": {Choice: "total", P: 1}, "window": {Choice: "all", P: 1}, "metric": {Choice: "distance", P: 1}}, 2026); q.Window != "since2025" {
		t.Fatalf("since 2025 read as %q", q.Window)
	}
}
