package coach

import (
	"fmt"
	"strings"
	"testing"
)

var legs = Rider{CP: 250, WPrime: 20000, Pmax: 1000, Recovery: 1, From: "model"}

// secs is n seconds at a power (W; <0: none, the keyboard's), cadence, heart rate and speed.
func secs(n int, p, c, hr, v float64) []Second {
	out := make([]Second, n)
	for i := range out {
		out[i] = Second{C: c, HR: hr, V: v}
		if p >= 0 {
			w := p
			out[i].P = &w
		}
	}
	return out
}

func ctxOn(toGo, grade float64) Context {
	return Context{Climb: &Climb{ToGo: toGo, Grade: grade}, Control: "route", MassKg: 83, CdA: .32, Units: "metric"}
}

var flat = Context{Control: "route", MassKg: 83, CdA: .32, Units: "metric"}

// Up a 2 km climb at 400 W with 11 kJ of W′ left: it's gone in 73 s, the top is minutes away:
// ease to what holds there (a little over CP). Said again only after its own quiet.
func TestEaseOnAClimb(t *testing.T) {
	s := NewSession(&legs)
	s.Add(secs(60, 400, 85, 160, 6))
	c := s.Next(ctxOn(2000, .07))
	if c == nil || c.Kind != "ease" || !strings.HasPrefix(c.Big, "Ease to ") || !strings.Contains(c.Small, "at 400 W your W′ is gone in 73 s") {
		t.Fatalf("cue %+v", c)
	}
	var w int
	if _, err := fmtSscan(c.Big, &w); err != nil || w < 255 || w > 290 {
		t.Fatalf("ease to %d (%v)", w, err)
	}
	s.Add(secs(10, 400, 85, 160, 6))
	if c := s.Next(ctxOn(1900, .07)); c != nil {
		t.Fatalf("within the quiet: %+v", c)
	}
	s.Add(secs(40, 260, 85, 160, 5))
	if c := s.Next(ctxOn(1700, .07)); c != nil && c.Kind == "ease" {
		t.Fatalf("ease again within its own quiet: %+v", c)
	}
}

// Fresh legs riding well under what holds to a 3 km top: push to it. Near the top with W′ in hand:
// go now, once a climb.
func TestPushAndGoNow(t *testing.T) {
	s := NewSession(&legs)
	s.Add(secs(60, 200, 85, 140, 4))
	c := s.Next(ctxOn(3000, .06))
	if c == nil || c.Kind != "push" || !strings.HasPrefix(c.Big, "Push: ") {
		t.Fatalf("push %+v", c)
	}
	g := NewSession(&legs)
	g.Add(secs(60, 240, 85, 150, 4))
	if c := g.Next(ctxOn(400, .06)); c == nil || c.Kind != "go" || c.Big != "Go now" || !strings.HasPrefix(c.Small, "400 m to the top") {
		t.Fatalf("go %+v", c)
	}
	g.Add(secs(70, 240, 85, 150, 4))
	if c := g.Next(ctxOn(300, .06)); c != nil && c.Kind == "go" {
		t.Fatalf("go twice on one climb: %+v", c)
	}
	// Off it, and onto the next one: go again.
	g.Add(secs(60, 200, 85, 140, 8))
	g.Next(flat)
	g.Add(secs(60, 240, 85, 150, 4))
	if c := g.Next(ctxOn(450, .07)); c == nil || c.Kind != "go" {
		t.Fatalf("the next climb's go: %+v", c)
	}
}

// Off a climb with W′ nearly spent and still over CP: ease under it.
func TestEmptyOffAClimb(t *testing.T) {
	s := NewSession(&legs)
	s.Add(secs(120, 410, 90, 170, 11))
	if c := s.Next(flat); c == nil || c.Kind != "empty" || c.Big != "Ease under 250 W" {
		t.Fatalf("cue %+v", c)
	}
}

// Grinding 60 rpm at threshold: spin, with ERG's own reason in ERG; smart and auto gears hold the
// cadence, so nothing there.
func TestSpin(t *testing.T) {
	s := NewSession(&legs)
	s.Add(secs(60, 240, 60, 150, 7))
	if c := s.Next(flat); c == nil || c.Kind != "spin" || c.Big != "Spin: 60 rpm" || !strings.HasPrefix(c.Small, "shift easier") {
		t.Fatalf("spin %+v", c)
	}
	e := NewSession(&legs)
	e.Add(secs(60, 240, 60, 150, 7))
	erg := flat
	erg.Control = "erg"
	if c := e.Next(erg); c == nil || !strings.HasPrefix(c.Small, "ERG holds the watts") {
		t.Fatalf("ERG spin %+v", c)
	}
	g := NewSession(&legs)
	g.Add(secs(60, 240, 60, 150, 7))
	gears := flat
	gears.Control = "gears"
	if c := g.Next(gears); c != nil {
		t.Fatalf("spin in auto gears: %+v", c)
	}
	// An easy 85 rpm: nothing.
	k := NewSession(&legs)
	k.Add(secs(60, 180, 85, 130, 8))
	if c := k.Next(flat); c != nil {
		t.Fatalf("easy riding: %+v", c)
	}
}

// The wheel ahead pulling away (8 m, then 12): back on it.
func TestWheel(t *testing.T) {
	s := NewSession(&legs)
	s.Add(secs(60, 200, 88, 140, 10))
	near := flat
	near.WheelGap, near.WheelID = 8, "b1"
	if c := s.Next(near); c != nil {
		t.Fatalf("first gap: %+v", c)
	}
	s.Add(secs(5, 190, 88, 140, 9.5))
	near.WheelGap = 12
	if c := s.Next(near); c == nil || c.Kind != "wheel" || c.Big != "Back on the wheel" || c.Small != "10 m and growing: closing it now costs least" {
		t.Fatalf("wheel %+v", c)
	}
	// Passing the rider on your wheel: the nearest ahead is now another, further up. Not a gap opening.
	p := NewSession(&legs)
	p.Add(secs(60, 260, 92, 150, 11))
	near.WheelGap, near.WheelID = 2, "b1"
	p.Next(near)
	p.Add(secs(5, 260, 92, 150, 11))
	near.WheelGap, near.WheelID = 12, "b2"
	if c := p.Next(near); c != nil {
		t.Fatalf("passing: %+v", c)
	}
}

// An hour at 200 W, the heart from 140 to 150 bpm: drift. Fuel from an hour in, each half hour,
// more past 2.5 hours.
func TestDriftAndFuel(t *testing.T) {
	f := NewSession(&legs)
	f.Add(secs(50*60, 200, 88, 140, 9))
	if c := f.Next(flat); c != nil {
		t.Fatalf("fuel at 50 min: %+v", c)
	}
	f.Add(secs(11*60, 200, 88, 140, 9))
	if c := f.Next(flat); c == nil || c.Kind != "fuel" || !strings.HasPrefix(c.Small, "an hour in: 30-60 g") {
		t.Fatalf("fuel %+v", c)
	}
	f.Add(secs(10*60, 200, 88, 140, 9))
	if c := f.Next(flat); c != nil && c.Kind == "fuel" {
		t.Fatalf("fuel again in 10 min: %+v", c)
	}
	f.Add(secs(21*60, 200, 88, 140, 9))
	if c := f.Next(flat); c == nil || c.Kind != "fuel" {
		t.Fatalf("fuel half an hour on: %+v", c)
	}
	f.Add(secs(60*60, 200, 88, 140, 9))
	if c := f.Next(flat); c == nil || c.Kind != "fuel" || !strings.HasPrefix(c.Small, "past 2½ hours: up to 90 g") {
		t.Fatalf("fuel past 2.5 h: %+v", c)
	}
	d := NewSession(&legs)
	d.Add(secs(35*60, 200, 88, 140, 9))
	d.Add(secs(25*60, 200, 88, 150, 9))
	if c := d.Next(flat); c == nil || c.Kind != "drift" || c.Big != "Heart up 7 %" {
		t.Fatalf("drift %+v", c)
	}
}

// The keyboard's watts aren't the rider's legs: nothing is said to them.
func TestNothingToTheKeyboard(t *testing.T) {
	s := NewSession(&legs)
	s.Add(secs(50*60, -1, 0, 0, 9))
	if c := s.Next(ctxOn(400, .08)); c != nil {
		t.Fatalf("keyboard: %+v", c)
	}
}

// No model and no FTP: no pacing words; a cadence word still (against 200 W).
func TestNoLegs(t *testing.T) {
	s := NewSession(nil)
	s.Add(secs(60, 400, 85, 160, 6))
	if c := s.Next(ctxOn(2000, .07)); c != nil {
		t.Fatalf("pacing without legs: %+v", c)
	}
	g := NewSession(nil)
	g.Add(secs(60, 200, 58, 150, 6))
	if c := g.Next(flat); c == nil || c.Kind != "spin" {
		t.Fatalf("spin without legs: %+v", c)
	}
}

// fmtSscan reads the watts out of "Ease to 270 W".
func fmtSscan(s string, w *int) (int, error) { return fmt.Sscanf(s, "Ease to %d W", w) }

// The review's false words, each quiet now: eased already (the 30 s still high), mid-sprint near the
// top, a heart that fell with the power, a top over 20 minutes away, a normal climbing cadence on a
// steep grade (and spin once a climb), W′ after a pause.
func TestNoFalseWords(t *testing.T) {
	eased := NewSession(&legs)
	eased.Add(secs(20, 600, 85, 165, 6))
	eased.Add(secs(10, 240, 85, 165, 5))
	if c := eased.Next(ctxOn(2000, .07)); c != nil && c.Kind == "ease" {
		t.Fatalf("ease after easing: %+v", c)
	}
	sprint := NewSession(&legs)
	sprint.Add(secs(28, 240, 85, 150, 4))
	sprint.Add(secs(2, 700, 100, 160, 6))
	if c := sprint.Next(ctxOn(400, .06)); c != nil && c.Kind == "go" {
		t.Fatalf("go now mid-sprint: %+v", c)
	}
	fell := NewSession(&legs)
	fell.Add(secs(35*60, 200, 88, 140, 9))
	fell.Add(secs(25*60, 176, 88, 130.4, 8.5))
	if c := fell.Next(flat); c != nil && c.Kind == "drift" {
		t.Fatalf("drift with the heart down: %+v", c)
	}
	far := NewSession(&legs)
	far.Add(secs(60, 200, 85, 140, 3))
	if c := far.Next(ctxOn(9000, .07)); c != nil && c.Kind == "push" {
		t.Fatalf("push to a top half an hour away: %+v", c)
	}
	steep := NewSession(&legs)
	steep.Add(secs(60, 250, 62, 160, 3))
	if c := steep.Next(ctxOn(3000, .08)); c != nil && c.Kind == "spin" {
		t.Fatalf("spin at 62 rpm on 8 %%: %+v", c)
	}
	grind := NewSession(&legs)
	grind.Add(secs(60, 250, 50, 160, 3))
	if c := grind.Next(ctxOn(3000, .08)); c == nil || c.Kind != "spin" {
		t.Fatalf("50 rpm on 8 %%: %+v", c)
	}
	grind.Add(secs(200, 250, 50, 160, 3))
	if c := grind.Next(ctxOn(2400, .08)); c != nil && c.Kind == "spin" {
		t.Fatalf("spin twice on one climb: %+v", c)
	}
	// W′ at a fifth, ten minutes stopped, half a minute back at 300 W: rested, nothing to ease.
	paused := NewSession(&legs)
	at := 0.0
	add := func(n int, p float64) {
		xs := secs(n, p, 85, 150, 6)
		for i := range xs {
			xs[i].T = at
			at++
		}
		paused.Add(xs)
	}
	add(100, 410)
	at += 600
	add(30, 300)
	if c := paused.Next(ctxOn(1500, .07)); c != nil && c.Kind == "ease" {
		t.Fatalf("ease after a rest: %+v", c)
	}
}

// W′ cues come from the rider's own model only: on an FTP's guess (W′ 80 × FTP) nothing about W′
// is said, though a cadence word still is. In ERG the watts cues say what to set the trainer to, and
// there's no "Go now". A W′ already spent reads as spent, never as gone in a negative time.
func TestCuesTheRiderCanTrust(t *testing.T) {
	guess := FTPRider(250)
	g := NewSession(&guess)
	g.Add(secs(60, 400, 85, 160, 6))
	if c := g.Next(ctxOn(2000, .07)); c != nil {
		t.Fatalf("a W′ cue on an FTP's guess: %+v", c)
	}
	grind := NewSession(&guess)
	grind.Add(secs(60, 240, 50, 150, 7))
	if c := grind.Next(flat); c == nil || c.Kind != "spin" {
		t.Fatalf("spin on an FTP: %+v", c)
	}
	erg := ctxOn(2000, .07)
	erg.Control = "erg"
	e := NewSession(&legs)
	e.Add(secs(60, 400, 85, 160, 6))
	if c := e.Next(erg); c == nil || c.Kind != "ease" || !strings.HasPrefix(c.Big, "Set ERG to ") {
		t.Fatalf("ease in ERG: %+v", c)
	}
	late := ctxOn(400, .06)
	late.Control = "erg"
	n := NewSession(&legs)
	n.Add(secs(60, 240, 85, 150, 4))
	if c := n.Next(late); c != nil && c.Kind == "go" {
		t.Fatalf("go now in ERG: %+v", c)
	}
	spent := NewSession(&legs)
	spent.Add(secs(140, 420, 85, 170, 6))
	if c := spent.Next(ctxOn(2000, .07)); c != nil && strings.Contains(c.Small, "gone in -") {
		t.Fatalf("a negative time: %+v", c)
	}
}

// Late in a long ride the rider's own fade holds the pacing: 20 kJ/kg in, a rider whose rides held
// 90 % of their fresh 20 minutes there is told a lower power holds to the top, and why.
func TestTiredLegsPaceLower(t *testing.T) {
	tired := legs
	tired.Fade, tired.WeightKg = []FadePoint{{AfterKJkg: 10, Share: .95}, {AfterKJkg: 20, Share: .9}}, 75
	watts := func(r Rider) (int, string) {
		s := NewSession(&r)
		s.Add(secs(8334, 180, 88, 140, 9)) // 1500 kJ at endurance pace: 20 kJ/kg at 75 kg
		s.Add(secs(60, 200, 85, 140, 4))
		c := s.Next(ctxOn(3000, .06))
		if c == nil || c.Kind != "push" {
			t.Fatalf("push %+v", c)
		}
		var w int
		fmt.Sscanf(c.Big, "Push: %d W", &w)
		return w, c.Small
	}
	fresh, freshWhy := watts(legs)
	late, lateWhy := watts(tired)
	if late >= fresh || late < fresh*85/100 {
		t.Fatalf("push %d W tired against %d fresh", late, fresh)
	}
	if strings.Contains(freshWhy, "your rides hold") || !strings.Contains(lateWhy, "(after 20 kJ/kg your rides hold 90 % of fresh)") {
		t.Fatalf("why: fresh %q, tired %q", freshWhy, lateWhy)
	}
	// Only what the rides measured: fresh before the first point, each point's share from it on.
	for kjkg, want := range map[float64]float64{5: 1, 10: .95, 15: .95, 20: .9, 30: .9} {
		if f := fadeAt(tired.Fade, kjkg); f != want {
			t.Fatalf("fade at %v kJ/kg: %v, want %v", kjkg, f, want)
		}
	}
	if fadeAt(nil, 30) != 1 {
		t.Fatal("no fade without points")
	}
}

// Today's form from the rider's own rides, said once five minutes in when it's past the usual: deep
// fatigue (and then no urging to push), or fresh legs. In between, nothing.
func TestFormSaidOnce(t *testing.T) {
	ride := func(form float64) *Session {
		r := legs
		r.Form = &Form{Fitness: 62, Fatigue: 62 - form, Form: form}
		return NewSession(&r)
	}
	tired := ride(-35)
	tired.Add(secs(240, 200, 85, 140, 8))
	if c := tired.Next(flat); c != nil {
		t.Fatalf("form before five minutes: %+v", c)
	}
	tired.Add(secs(70, 200, 85, 140, 8))
	if c := tired.Next(flat); c == nil || c.Kind != "form" || c.Big != "Go easy today" || !strings.HasPrefix(c.Small, "Form -35 (fitness 62 less fatigue 97, from your rides)") {
		t.Fatalf("tired %+v", c)
	}
	tired.Add(secs(120, 200, 85, 140, 4))
	if c := tired.Next(ctxOn(3000, .06)); c != nil && (c.Kind == "push" || c.Kind == "form") {
		t.Fatalf("on a tired day: %+v", c)
	}
	fresh := ride(18)
	fresh.Add(secs(310, 200, 85, 140, 8))
	if c := fresh.Next(flat); c == nil || c.Big != "Fresh legs today" || !strings.HasPrefix(c.Small, "Form +18 (fitness 62 less fatigue 44") {
		t.Fatalf("fresh %+v", c)
	}
	// After a ride today: not fresh, whatever the numbers.
	again := ride(18)
	again.rider.Form.Today = true
	again.Add(secs(310, 200, 85, 140, 8))
	if c := again.Next(flat); c != nil && c.Kind == "form" {
		t.Fatalf("fresh after a ride today: %+v", c)
	}
	usual := ride(-12)
	usual.Add(secs(310, 200, 85, 140, 8))
	if c := usual.Next(flat); c != nil && c.Kind == "form" {
		t.Fatalf("a usual day: %+v", c)
	}
}

// At the foot of a timed climb ridden before: the power of the rider's best there, its time and
// their last, once a ride; not part-way up, nor where they have no time. A word said just before
// the foot doesn't hold it, and it holds the pacing words only a little.
func TestClimbMemory(t *testing.T) {
	foot := ctxOn(2900, .06)
	foot.Climb.Segment, foot.Climb.Into = "kom1", 20
	s := NewSession(&legs)
	s.Remember("kom1", &Memory{BestMs: 760000, BestW: 285, BestDays: 9, LastMs: 785000, LastW: 278, LastDays: 2, Times: 3})
	s.Add(secs(60, 200, 85, 140, 4))
	c := s.Next(foot)
	if c == nil || c.Kind != "memory" || c.Big != "Best here 285 W" || c.Small != "12:40, 9 days ago · last: 13:05 at 278 W" || c.Say != "Your best here: 12 minutes 40, at 285 watts." {
		t.Fatalf("memory %+v", c)
	}
	s.Add(secs(60, 200, 85, 140, 4))
	if c := s.Next(foot); c != nil && c.Kind == "memory" {
		t.Fatalf("twice: %+v", c)
	}
	up := ctxOn(1500, .06)
	up.Climb.Segment, up.Climb.Into = "kom1", 1400
	late := NewSession(&legs)
	late.Remember("kom1", &Memory{BestMs: 760000, Times: 1})
	late.Add(secs(60, 200, 85, 140, 4))
	if c := late.Next(up); c != nil && c.Kind == "memory" {
		t.Fatalf("half-way up: %+v", c)
	}
	none := NewSession(&legs)
	none.Remember("kom1", nil)
	none.Add(secs(60, 200, 85, 140, 4))
	if c := none.Next(foot); c != nil && c.Kind == "memory" {
		t.Fatalf("never ridden: %+v", c)
	}
	// Its power not known: its time, and how long ago.
	bare := NewSession(&legs)
	bare.Remember("kom1", &Memory{BestMs: 760000, BestDays: 1, LastMs: 790000, LastDays: 0, Times: 2})
	bare.Add(secs(60, 200, 85, 140, 4))
	if c := bare.Next(foot); c == nil || c.Big != "Best here 12:40" || c.Small != "yesterday · last: 13:10" {
		t.Fatalf("without power %+v", c)
	}
	// A word just before the foot: the memory still comes at the foot, and an "Ease" soon after.
	busy := NewSession(&legs)
	busy.Remember("kom1", &Memory{BestMs: 760000, BestW: 285, BestDays: 9, Times: 1})
	busy.Add(secs(3600, 200, 85, 140, 8))
	if c := busy.Next(flat); c == nil || c.Kind != "fuel" {
		t.Fatalf("fuel %+v", c)
	}
	busy.Add(secs(15, 420, 85, 140, 4))
	if c := busy.Next(foot); c == nil || c.Kind != "memory" {
		t.Fatalf("memory 15 s after a word: %+v", c)
	}
	busy.Add(secs(12, 420, 85, 140, 4))
	if c := busy.Next(foot); c == nil || c.Kind != "ease" {
		t.Fatalf("ease 12 s after the memory: %+v", c)
	}
}

// Spoken clocks read as said: it said "1 minutes 5" and "2 minutes 0".
func TestSpokenClockReadsAsSaid(t *testing.T) {
	for ms, want := range map[float64]string{1000: "1 second", 45_000: "45 seconds", 65_000: "1 minute 5", 120_000: "2 minutes", 125_000: "2 minutes 5", 60_000: "1 minute"} {
		if got := spokenClock(ms); got != want {
			t.Fatalf("spokenClock(%.0f) = %q, want %q", ms, got, want)
		}
	}
}

// Imperial distances read as the game's (feet, then miles): it said "440 yd" beside the card's "0.2 mi".
func TestTheCoachsDistancesReadAsTheGames(t *testing.T) {
	for _, c := range []struct {
		m            float64
		units, shown string
		said         string
	}{{400, "imperial", "0.2 mi", "0.2 miles"}, {200, "imperial", "660 ft", "650 feet"}, {2400, "metric", "2.4 km", "2400 metres"}, {430, "metric", "430 m", "430 metres"}} {
		if got := distance(c.m, c.units); got != c.shown {
			t.Fatalf("distance(%.0f, %s) = %q, want %q", c.m, c.units, got, c.shown)
		}
		if got := spokenDistance(c.m, c.units); got != c.said {
			t.Fatalf("spokenDistance(%.0f, %s) = %q, want %q", c.m, c.units, got, c.said)
		}
	}
}
