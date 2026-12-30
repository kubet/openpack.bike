package api

import (
	"context"
	"encoding/json"
	"log/slog"
	"math"
	"net/http"
	"regexp"
	"strconv"
	"sync"
	"time"

	"openpack/backend/internal/analysis"
	"openpack/backend/internal/coach"
	"openpack/backend/internal/store"
)

// The live coach (paid; internal/coach): as a ride goes, the game sends its recorded seconds, a
// few at a time, with the road around the rider; the ride's session here keeps them (W′ as it
// goes, the heart's drift, what was said when) and answers with what to do now, or nothing.
//
// POST /api/v1/me/coach {ride, from, seconds, live, context} → {next, cue?}. `from` is the index
// of the first second sent; the session takes the seconds from the one it expects (`next`: a
// session that is new, or lost to a restart, asks from 0, and the game sends the ride from there,
// coachChunk at a time). Only a call that brings the ride up to now (`live`) is answered with a cue.
// Calls on one ride are taken one at a time.

const (
	coachChunk    = 600 // seconds a call may carry (about 25 KB)
	coachIdle     = 20 * time.Minute
	coachMax      = 5000 // sessions kept at once
	coachPerUser  = 3    // and a rider's (their latest rides)
	coachRiderTTL = 30 * time.Minute
)

// coachSessions keeps the rides' sessions and each rider's legs. Its lock covers the maps alone: a
// ride's session has its own (one call at a time on a ride), and a rider's legs are made under
// theirs, so making one (the model from their rides) holds no one else up.
type coachSessions struct {
	mu     sync.Mutex
	by     map[string]*coachEntry
	riders map[string]*coachLegs
	swept  time.Time
}

type coachEntry struct {
	mu   sync.Mutex
	user string
	s    *coach.Session // made on the first call, with the rider's legs
	seen time.Time
}

type coachLegs struct {
	mu    sync.Mutex
	rider *coach.Rider
	at    time.Time
	made  bool
}

// entry is the ride's entry, new if need be (idle ones go; a rider's oldest goes past coachPerUser);
// nil when the coach is full.
func (c *coachSessions) entry(user, ride string, now time.Time) *coachEntry {
	c.mu.Lock()
	defer c.mu.Unlock()
	if c.by == nil {
		c.by, c.riders = map[string]*coachEntry{}, map[string]*coachLegs{}
	}
	if now.Sub(c.swept) > time.Minute {
		for k, e := range c.by {
			if now.Sub(e.seen) > coachIdle {
				delete(c.by, k)
			}
		}
		// (One being made holds its lock: skipped, never waited on with every rider's lock held.)
		for k, l := range c.riders {
			if !l.mu.TryLock() {
				continue
			}
			old := now.Sub(l.at) > coachRiderTTL
			l.mu.Unlock()
			if old {
				delete(c.riders, k)
			}
		}
		c.swept = now
	}
	key := user + "/" + ride
	e := c.by[key]
	if e == nil {
		var mine []string
		for k, o := range c.by {
			if o.user == user {
				mine = append(mine, k)
			}
		}
		for len(mine) >= coachPerUser {
			oldest := 0
			for i, k := range mine {
				if c.by[k].seen.Before(c.by[mine[oldest]].seen) {
					oldest = i
				}
			}
			delete(c.by, mine[oldest])
			mine = append(mine[:oldest], mine[oldest+1:]...)
		}
		if len(c.by) >= coachMax {
			return nil
		}
		e = &coachEntry{user: user}
		c.by[key] = e
	}
	e.seen = now
	return e
}

// legs is the rider's legs, made once a coachRiderTTL (under the rider's own lock); false when they
// couldn't be read (the database busy), not kept: the next call reads them again.
func (c *coachSessions) legs(user string, now time.Time, build func() (*coach.Rider, bool)) (*coach.Rider, bool) {
	c.mu.Lock()
	l := c.riders[user]
	if l == nil {
		l = &coachLegs{}
		c.riders[user] = l
	}
	c.mu.Unlock()
	l.mu.Lock()
	defer l.mu.Unlock()
	if !l.made || now.Sub(l.at) > coachRiderTTL {
		rider, ok := build()
		if !ok {
			return nil, false
		}
		l.rider, l.at, l.made = rider, now, true
	}
	return l.rider, true
}

func (s *Server) coach(w http.ResponseWriter, r *http.Request, u store.User) {
	if !s.plan(u).Coach {
		writeError(w, http.StatusForbidden, "plan", "The live coach comes with the paid plan.")
		return
	}
	if !s.coachPace.Allow(u.ID, s.now()) {
		writeError(w, http.StatusTooManyRequests, "rate_limited", "The coach is getting too much at once.")
		return
	}
	var in struct {
		Ride    string         `json:"ride"`
		From    int            `json:"from"`
		Seconds []coach.Second `json:"seconds"`
		Live    bool           `json:"live"`
		Context coach.Context  `json:"context"`
	}
	if !readJSON(w, r, &in) {
		return
	}
	if in.Ride == "" || len(in.Ride) > 64 || in.From < 0 || len(in.Seconds) > coachChunk || !validSeconds(in.Seconds) || !validCoachContext(&in.Context) {
		writeError(w, http.StatusBadRequest, "bad_request", "That isn't a ride's seconds.")
		return
	}
	now := s.now()
	e := s.coaches.entry(u.ID, in.Ride, now)
	if e == nil {
		writeError(w, http.StatusServiceUnavailable, "busy", "The coach is busy: it'll be back.")
		return
	}
	e.mu.Lock()
	defer e.mu.Unlock()
	if e.s == nil {
		// The rider's legs on a context of their own: a request cancelled meanwhile mustn't leave a
		// whole ride without pacing. Not read (the database busy): asked again on the next call.
		legs, ok := s.coaches.legs(u.ID, now, func() (*coach.Rider, bool) {
			ctx, cancel := context.WithTimeout(context.WithoutCancel(r.Context()), 5*time.Second)
			defer cancel()
			return s.coachRider(ctx, u.ID)
		})
		if !ok {
			writeError(w, http.StatusServiceUnavailable, "busy", "The coach is busy: it'll be back.")
			return
		}
		e.s = coach.NewSession(legs)
	}
	sess := e.s
	// The rider's past on the timed climb under them: looked up once a climb a ride (an error: next call).
	if c := in.Context.Climb; c != nil && coachKey.MatchString(c.Segment) && coachKey.MatchString(in.Context.Map) && !sess.Remembers(c.Segment) {
		if best, last, n, err := s.opt.Store.SegmentHistory(r.Context(), u.ID, in.Context.Map, c.Segment); err == nil {
			sess.Remember(c.Segment, memoryOf(best, last, n, now.In(s.riderZone(r.Context(), u.ID))))
		}
	}
	next := sess.Seconds()
	// Seconds from further on than it has: it asks for the ones between.
	if in.From > next {
		writeJSON(w, http.StatusOK, map[string]any{"next": next})
		return
	}
	if skip := next - in.From; skip < len(in.Seconds) {
		sess.Add(in.Seconds[skip:])
	}
	out := map[string]any{"next": sess.Seconds()}
	if in.Live && in.From+len(in.Seconds) >= sess.Seconds() {
		// The free ride's word (pace.go), held between calls; then a cue, when one is due.
		if st := sess.State(in.Context); st != nil {
			out["state"] = st
		}
		if cue := sess.Next(in.Context); cue != nil {
			out["cue"] = cue
			// Which words the coach says, and how often (never who to, nor their numbers).
			slog.Info("coach cue", "kind", cue.Kind)
		}
	}
	writeJSON(w, http.StatusOK, out)
}

// coachRider is the rider's legs for the coach: their power model (90 days) at their own W′
// recovery rate and their own fade late in a ride (durability, coachFade), else their FTP (op:ftp,
// as they set it), else none; false when they couldn't be read.
func (s *Server) coachRider(ctx context.Context, userID string) (*coach.Rider, bool) {
	now := s.now()
	loads, err := s.opt.Store.RideLoads(ctx, userID, now.Add(-modelWindow).UnixMilli())
	if err != nil {
		return nil, false
	}
	doc, _, err := s.opt.Store.Preferences(ctx, userID)
	if err != nil {
		return nil, false
	}
	var prefs map[string]string
	if json.Unmarshal([]byte(doc), &prefs) != nil {
		prefs = map[string]string{}
	}
	m := analysis.FitModel(analysis.FitCurve(rideCurves(loads, func(store.RideLoad) bool { return true })))
	if m.OK {
		rec := s.riderRecovery(ctx, userID, m, now.UnixMilli()+1, "")
		r := &coach.Rider{CP: m.CP, WPrime: m.WPrime, Pmax: m.Pmax, Recovery: rec.R, From: "model"}
		if kg, err := strconv.ParseFloat(prefs["op:weight"], 64); err == nil && kg >= 30 && kg <= 200 {
			r.Fade, r.WeightKg = coachFade(s.riderDurability(ctx, userID, now.Add(-modelWindow).UnixMilli())), kg
		}
		r.Form = s.coachForm(ctx, userID, m, now)
		return r, true
	}
	if ftp, err := strconv.ParseFloat(prefs["op:ftp"], 64); err == nil && ftp >= 50 && ftp <= 600 {
		r := coach.FTPRider(ftp)
		return &r, true
	}
	return nil, true
}

// coachKey: a route's or a segment's name as the coach is told it.
var coachKey = regexp.MustCompile(`^[A-Za-z0-9_-]{1,120}$`)

// memoryOf is the coach's memory of a climb from the rider's times there (nil: none), `now` in the
// rider's own time: how long ago in their calendar days (last night's ride is yesterday's).
func memoryOf(best, last store.SegmentTime, n int, now time.Time) *coach.Memory {
	if n == 0 {
		return nil
	}
	days := func(at int64) int {
		return int(civilDay(now).Sub(civilDay(time.UnixMilli(at).In(now.Location()))).Hours() / 24)
	}
	w := func(p *float64) float64 {
		if p == nil {
			return 0
		}
		return *p
	}
	return &coach.Memory{BestMs: best.Ms, BestW: w(best.AvgW), BestDays: days(best.At), LastMs: last.Ms, LastW: w(last.AvgW), LastDays: days(last.At), Times: n}
}

// coachForm is today's fitness, fatigue and form as Your fitness has them (riderDayLoads, PMC, in
// the rider's own days: the offset of their last ride), as formOf says; nil when not known.
func (s *Server) coachForm(ctx context.Context, userID string, model analysis.Model, now time.Time) *coach.Form {
	loads, err := s.opt.Store.RideLoads(ctx, userID, now.Add(-pmcWindow).UnixMilli())
	if err != nil || len(loads) == 0 {
		return nil
	}
	loc := s.riderZone(ctx, userID)
	return formOf(riderDayLoads(loads, s.riderFacts(ctx, userID), model, s.riderHRMax(ctx, userID), loc, now).days, now.In(loc))
}

// riderZone is the rider's own time (the UTC offset their last ride began at; UTC when not known).
func (s *Server) riderZone(ctx context.Context, userID string) *time.Location {
	if t, err := s.opt.Store.Totals(ctx, userID); err == nil && t.TZOffsetMin != 0 {
		return time.FixedZone("rider", int(t.TZOffsetMin)*60)
	}
	return time.UTC
}

// civilDay is midnight UTC on t's date where t is (days between two are whole, whatever the zone).
func civilDay(t time.Time) time.Time {
	y, m, d := t.Date()
	return time.Date(y, m, d, 0, 0, 0, 0, time.UTC)
}

// formOf is the rider's form from their days' loads, `now` in their own time: yesterday's fitness
// less fatigue (the PMC's TSB), or today's once they've ridden today (Today). Nil until it means
// something: a load in the last six weeks, rides going back six weeks (fitness starts from nothing
// at the first ride: three hard days in, anyone reads as deeply tired) and fitness of formMinCTL.
// The numbers are whole, and the form is the one less the other as said.
func formOf(days []analysis.DayLoad, now time.Time) *coach.Form {
	first, loaded, recent := time.Time{}, false, now.Add(-42*24*time.Hour)
	for _, d := range days {
		if d.TSS <= 0 {
			continue
		}
		loaded = loaded || !d.Day.Before(recent)
		if first.IsZero() || d.Day.Before(first) {
			first = d.Day
		}
	}
	if !loaded || first.After(now.AddDate(0, 0, -42)) {
		return nil
	}
	pmc := analysis.PMC(days, now.AddDate(0, 0, -1), now)
	if len(pmc) < 2 {
		return nil
	}
	day, today := pmc[len(pmc)-2], pmc[len(pmc)-1].TSS > 0
	if today {
		day = pmc[len(pmc)-1]
	}
	if day.CTL < formMinCTL {
		return nil
	}
	fitness, fatigue := math.Round(day.CTL), math.Round(day.ATL)
	return &coach.Form{Fitness: fitness, Fatigue: fatigue, Form: fitness - fatigue, Today: today}
}

// formMinCTL: the fitness under which form isn't said (a few hours a week).
const formMinCTL = 20

// coachFade is how the rider's best 20 minutes held after 10 and 20 kJ/kg of work, as a share of
// their fresh best, from their rides. A threshold counts once fadeRides rides reached it, and the
// share is at most 1, and one under fadeFloor isn't taken: rides show the best ridden late, not the
// best possible (a rider who never went hard late would read as fading more than they do; studies
// find 5–15 % after this much work: Maunder et al. 2021, Spragg et al. 2023).
func coachFade(p analysis.DurabilityProfile) []coach.FadePoint {
	best := func(after int) float64 {
		for _, b := range p.Best {
			if b.After == after && b.S == fadeS {
				return b.W
			}
		}
		return 0
	}
	fresh := best(0)
	if fresh <= 0 {
		return nil
	}
	var out []coach.FadePoint
	for _, after := range []int{10, 20} {
		// A late best far under fresh is rides that didn't go hard late: not known, not a fade.
		if w := best(after); w >= fadeFloor*fresh && p.Reached[after] >= fadeRides {
			out = append(out, coach.FadePoint{AfterKJkg: float64(after), Share: math.Min(1, w/fresh)})
		}
	}
	return out
}

// fadeS: the effort the fade is read from (20 minutes, the closest to CP); fadeRides and fadeFloor
// as coachFade says.
const (
	fadeS     = 1200
	fadeRides = 3
	fadeFloor = .85
)

func validSeconds(xs []coach.Second) bool {
	in := func(v, lo, hi float64) bool { return !math.IsNaN(v) && v >= lo && v <= hi }
	for i, x := range xs {
		if (x.P != nil && !in(*x.P, 0, 2500)) || !in(x.C, 0, 250) || !in(x.HR, 0, 250) || !in(x.V, 0, 30) || !in(x.T, 0, 7*24*3600) || (i > 0 && x.T < xs[i-1].T) {
			return false
		}
	}
	return true
}

// validCoachContext checks the road around the rider, filling a missing rider's mass and drag.
func validCoachContext(c *coach.Context) bool {
	in := func(v, lo, hi float64) bool { return !math.IsNaN(v) && v >= lo && v <= hi }
	if c.MassKg == 0 {
		c.MassKg = 83
	}
	if c.CdA == 0 {
		c.CdA = .32
	}
	switch c.Control {
	case "", "off", "erg", "gears", "route":
	default:
		return false
	}
	if c.Units != "imperial" {
		c.Units = "metric"
	}
	if c.Climb != nil && (!in(c.Climb.ToGo, 0, 50000) || !in(c.Climb.Grade, -.3, .3) || !in(c.Climb.Into, 0, 200000)) {
		return false
	}
	// The road ahead: a few kilometres in steps (grades in per mille, headwinds in dm/s), each held
	// to ±300 (a step of a mapped route can read steeper than any road: not a reason to refuse the
	// call, and with it the ride's seconds).
	if a := c.Ahead; a != nil {
		if !in(a.StepM, 50, 500) || len(a.Grades) > 100 || len(a.Winds) > 100 {
			return false
		}
		clamp := func(v float64) float64 { return math.Max(-300, math.Min(300, v)) }
		for i := range a.Grades {
			a.Grades[i] = clamp(a.Grades[i])
		}
		for i := range a.Winds {
			a.Winds[i] = clamp(a.Winds[i])
		}
	}
	switch c.Intent {
	case "", "auto", "easy", "steady", "hard":
	default:
		return false
	}
	return in(c.MassKg, 30, 250) && in(c.CdA, .1, 1) && in(c.WheelGap, 0, 1000) && len(c.WheelID) <= 64
}
