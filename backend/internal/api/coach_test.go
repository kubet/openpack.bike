package api

import (
	"context"
	"math"
	"sync"
	"testing"
	"time"

	"openpack/backend/internal/analysis"
	"openpack/backend/internal/coach"
	"openpack/backend/internal/plans"
	"openpack/backend/internal/store"
)

// The live coach: the paid plan's; a ride's seconds taken from where its session is (a gap asked
// back for, an overlap not taken twice), a cue only on a call that brings it up to now.
func TestLiveCoach(t *testing.T) {
	e := newEnv(t, plans.Free)
	eve := e.rider()
	u := eve.signIn("eve@example.com", "Eve")
	grind := func(n int) []map[string]any {
		out := make([]map[string]any, n)
		for i := range out {
			out[i] = map[string]any{"p": 240, "c": 60, "hr": 150, "v": 7}
		}
		return out
	}
	type reply struct {
		Next int
		Cue  *struct{ Kind, Big, Small string }
	}
	call := func(from int, seconds []map[string]any, live bool) (int, reply) {
		var out reply
		st := eve.do("POST", "/api/v1/me/coach", map[string]any{"ride": "r1", "from": from, "seconds": seconds, "live": live, "context": map[string]any{"control": "route", "massKg": 83, "cdA": .32}}, &out)
		return st, out
	}
	if st, _ := call(0, grind(60), true); st != 403 {
		t.Fatalf("a free rider → %d, want 403", st)
	}
	if err := e.store.SetUserTier(context.Background(), u.ID, "paid"); err != nil {
		t.Fatal(err)
	}
	var me struct{ Plan struct{ Coach bool } }
	if eve.do("GET", "/api/v1/me", nil, &me); !me.Plan.Coach {
		t.Fatal("the paid plan has no coach")
	}
	// Caught up but not live: taken, nothing said.
	if st, out := call(0, grind(60), false); st != 200 || out.Next != 60 || out.Cue != nil {
		t.Fatalf("not live → %d %+v", st, out)
	}
	// A gap: it asks from 60.
	if st, out := call(100, grind(5), true); st != 200 || out.Next != 60 || out.Cue != nil {
		t.Fatalf("a gap → %d %+v", st, out)
	}
	// From 30: the 30 it has are left out, the rest taken; grinding 60 rpm at 240 W: spin.
	st, out := call(30, grind(60), true)
	if st != 200 || out.Next != 90 || out.Cue == nil || out.Cue.Kind != "spin" || out.Cue.Big != "Spin: 60 rpm" {
		t.Fatalf("live → %d %+v", st, out)
	}
	// Not seconds: refused.
	bad := grind(5)
	bad[2]["p"] = 5000
	if st, _ := call(90, bad, true); st != 400 {
		t.Fatalf("5000 W → %d", st)
	}
	if st, _ := call(90, grind(coachChunk+1), true); st != 400 {
		t.Fatalf("too many seconds → %d", st)
	}
}

// Calls on one ride at once are taken in turn (run with -race: no two touch its session together);
// a rider's fourth ride lets their oldest session go.
func TestLiveCoachTogether(t *testing.T) {
	e := newEnv(t, plans.Free)
	fay := e.rider()
	u := fay.signIn("fay@example.com", "Fay")
	if err := e.store.SetUserTier(context.Background(), u.ID, "paid"); err != nil {
		t.Fatal(err)
	}
	sec := func(n int, t0 int) []map[string]any {
		out := make([]map[string]any, n)
		for i := range out {
			out[i] = map[string]any{"t": t0 + i, "p": 240, "c": 60, "hr": 150, "v": 7}
		}
		return out
	}
	post := func(ride string, from int, seconds []map[string]any) (int, int) {
		var out struct{ Next int }
		st := fay.do("POST", "/api/v1/me/coach", map[string]any{"ride": ride, "from": from, "seconds": seconds, "live": true, "context": map[string]any{"control": "route"}}, &out)
		return st, out.Next
	}
	var wg sync.WaitGroup
	for i := range 12 {
		wg.Add(1)
		go func() { defer wg.Done(); post("r1", i*5, sec(5, i*5)) }()
	}
	wg.Wait()
	if st, next := post("r1", 1000, sec(1, 1000)); st != 200 || next == 0 || next%5 != 0 {
		t.Fatalf("after calls together → %d next %d", st, next)
	}
	for _, ride := range []string{"r2", "r3", "r4"} {
		if st, _ := post(ride, 0, sec(10, 0)); st != 200 {
			t.Fatalf("%s → %d", ride, st)
		}
	}
	// r1 went (the oldest of four): it asks again from 0.
	if st, next := post("r1", 1000, sec(1, 1000)); st != 200 || next != 0 {
		t.Fatalf("the oldest session kept: %d next %d", st, next)
	}
}

// A rider's legs are made under their own lock: one rider's slow model holds no one else up.
func TestCoachLegsDontWait(t *testing.T) {
	var c coachSessions
	now := time.Now()
	c.entry("a", "r", now)
	started := make(chan struct{})
	go c.legs("a", now, func() (*coach.Rider, bool) { close(started); time.Sleep(time.Second); return nil, true })
	<-started
	begin := time.Now()
	if e := c.entry("b", "r", now); e == nil {
		t.Fatal("no entry")
	}
	r := coach.FTPRider(250)
	if got, _ := c.legs("b", now, func() (*coach.Rider, bool) { return &r, true }); got == nil || time.Since(begin) > 200*time.Millisecond {
		t.Fatalf("b waited %v behind a's legs", time.Since(begin))
	}
}

// Legs that couldn't be read (the database busy) aren't kept as none for half an hour: the next
// call reads them again, and the ride gets its pacing.
func TestCoachLegsReadAgainAfterAFailure(t *testing.T) {
	var c coachSessions
	now := time.Now()
	c.entry("u", "ride", now)
	calls := 0
	if _, ok := c.legs("u", now, func() (*coach.Rider, bool) { calls++; return nil, false }); ok {
		t.Fatal("a failed read was taken as legs")
	}
	r := coach.FTPRider(250)
	if got, ok := c.legs("u", now, func() (*coach.Rider, bool) { calls++; return &r, true }); !ok || got == nil || calls != 2 {
		t.Fatalf("read again: %v %v, %d reads", got, ok, calls)
	}
}

// The coach's fade from the rider's rides: their best 20 minutes after 10 and 20 kJ/kg against
// fresh, once 3 rides reached each; a late best far under fresh (rides that didn't go hard late)
// isn't taken, and one over fresh is 100 %.
func TestCoachFade(t *testing.T) {
	p := analysis.DurabilityProfile{Best: []analysis.DurabilityBest{
		{After: 0, S: 1200, W: 300}, {After: 10, S: 1200, W: 285}, {After: 20, S: 1200, W: 210},
		{After: 0, S: 300, W: 380},
	}, Reached: map[int]int{10: 4, 20: 3}}
	got := coachFade(p)
	if len(got) != 1 || got[0] != (coach.FadePoint{AfterKJkg: 10, Share: .95}) {
		t.Fatalf("fade %+v", got)
	}
	p.Best[2].W = 270
	if got := coachFade(p); len(got) != 2 || got[1] != (coach.FadePoint{AfterKJkg: 20, Share: .9}) {
		t.Fatalf("fade %+v", got)
	}
	p.Reached[20] = 2
	if got := coachFade(p); len(got) != 1 {
		t.Fatalf("20 kJ/kg reached twice counted: %+v", got)
	}
	if got := coachFade(analysis.DurabilityProfile{}); got != nil {
		t.Fatalf("no rides: %+v", got)
	}
}

// Form, as the coach says it: yesterday's fitness less fatigue, whole numbers that add up, today's
// once the rider has ridden today; nothing for a new rider (fitness starts from nothing at the
// first ride) nor for one riding a few hours a week.
func TestCoachForm(t *testing.T) {
	now := time.Date(2026, 10, 7, 18, 0, 0, 0, time.UTC)
	days := func(n int, tss float64, last time.Time) []analysis.DayLoad {
		var out []analysis.DayLoad
		for i := n - 1; i >= 0; i-- {
			out = append(out, analysis.DayLoad{Day: last.AddDate(0, 0, -i), TSS: tss})
		}
		return out
	}
	yesterday := now.AddDate(0, 0, -1)
	if f := formOf(days(3, 120, yesterday), now); f != nil {
		t.Fatalf("three hard days of a new rider: %+v", f)
	}
	if f := formOf(days(20, 100, yesterday), now); f != nil {
		t.Fatalf("a new rider's first three weeks: %+v", f)
	}
	if f := formOf(days(60, 10, yesterday), now); f != nil {
		t.Fatalf("a few hours a week: %+v", f)
	}
	block := append(days(60, 60, yesterday.AddDate(0, 0, -3)), days(3, 160, yesterday)...)
	pmc := analysis.PMC(block, yesterday, now)
	f := formOf(block, now)
	if f == nil || f.Today || f.Fitness != math.Round(pmc[0].CTL) || f.Fatigue != math.Round(pmc[0].ATL) || f.Form != f.Fitness-f.Fatigue {
		t.Fatalf("form %+v, yesterday %+v", f, pmc[0])
	}
	// A morning ride today: today's numbers, with it.
	morning := append(block, analysis.DayLoad{Day: now.Add(-8 * time.Hour), TSS: 150})
	pmc = analysis.PMC(morning, yesterday, now)
	f = formOf(morning, now)
	if f == nil || !f.Today || f.Fitness != math.Round(pmc[1].CTL) || f.Fatigue != math.Round(pmc[1].ATL) || f.Form != f.Fitness-f.Fatigue {
		t.Fatalf("form after a ride today %+v, today %+v", f, pmc[1])
	}
}

// The memory's days are the rider's calendar days: last night's 20:00 ride is yesterday's at 08:00,
// in their own zone.
func TestMemoryDays(t *testing.T) {
	zone := time.FixedZone("rider", 2*3600)
	now := time.Date(2026, 10, 7, 8, 0, 0, 0, zone)
	at := func(d time.Time) store.SegmentTime { return store.SegmentTime{Ms: 760000, At: d.UnixMilli()} }
	m := memoryOf(at(time.Date(2026, 10, 6, 20, 0, 0, 0, zone)), at(time.Date(2026, 10, 7, 0, 30, 0, 0, zone)), 2, now)
	if m == nil || m.BestDays != 1 || m.LastDays != 0 {
		t.Fatalf("memory %+v", m)
	}
	if m := memoryOf(at(time.Date(2026, 9, 28, 23, 0, 0, 0, zone)), at(time.Date(2026, 9, 28, 23, 0, 0, 0, zone)), 1, now); m.BestDays != 9 {
		t.Fatalf("nine days ago: %+v", m)
	}
}

// With the road ahead, a live call brings the free ride's state (pace.go): the word and its band,
// from the rider's legs (here their FTP); without it (a client from before), none.
func TestLiveCoachState(t *testing.T) {
	e := newEnv(t, plans.Free)
	eve := e.rider()
	u := eve.signIn("eve@example.com", "Eve")
	if err := e.store.SetUserTier(context.Background(), u.ID, "paid"); err != nil {
		t.Fatal(err)
	}
	if st := eve.do("PUT", "/api/v1/me/preferences", map[string]any{"preferences": map[string]any{"op:ftp": "250"}, "version": 0}, nil); st != 200 {
		t.Fatalf("ftp → %d", st)
	}
	easy := make([]map[string]any, 60)
	for i := range easy {
		easy[i] = map[string]any{"t": i, "p": 120, "c": 88, "hr": 130, "v": 8}
	}
	ahead := map[string]any{"stepM": 100, "grades": make([]float64, 30), "winds": make([]float64, 30)}
	var out struct {
		State *struct {
			Kind, Intent string
			Lo, Hi       float64
		}
	}
	ctx := map[string]any{"control": "route", "massKg": 83, "cdA": .32, "ahead": ahead, "intent": "auto"}
	if st := eve.do("POST", "/api/v1/me/coach", map[string]any{"ride": "r1", "from": 0, "seconds": easy, "live": true, "context": ctx}, &out); st != 200 || out.State == nil || out.State.Kind != "hold" || out.State.Lo != 150 || out.State.Hi != 188 || out.State.Intent != "steady" {
		t.Fatalf("state → %d %+v", st, out.State)
	}
	out.State = nil
	delete(ctx, "ahead")
	if st := eve.do("POST", "/api/v1/me/coach", map[string]any{"ride": "r1", "from": 60, "seconds": easy[:5], "live": true, "context": ctx}, &out); st != 200 || out.State != nil {
		t.Fatalf("no road ahead → %d %+v", st, out.State)
	}
	// A step steeper than any road (a mapped route's glitch): held to 30 %, the call taken.
	ctx["ahead"], ctx["intent"] = map[string]any{"stepM": 100, "grades": []float64{900, 0, 0}}, "auto"
	if st := eve.do("POST", "/api/v1/me/coach", map[string]any{"ride": "r1", "from": 65, "seconds": easy[:5], "live": true, "context": ctx}, &out); st != 200 || out.State == nil {
		t.Fatalf("a 90 %% step → %d %+v", st, out.State)
	}
	ctx["intent"] = "insane"
	if st := eve.do("POST", "/api/v1/me/coach", map[string]any{"ride": "r1", "from": 70, "seconds": easy[:5], "live": true, "context": ctx}, nil); st != 400 {
		t.Fatalf("an intent of no kind → %d", st)
	}
}
