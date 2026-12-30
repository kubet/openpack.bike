package api

import (
	"bytes"
	"compress/gzip"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"log/slog"
	"math"
	"net/http"
	"runtime/debug"
	"strconv"
	"strings"
	"sync"
	"time"

	"openpack/backend/internal/analysis"
	"openpack/backend/internal/store"
)

// Ride analysis for signed-in riders (internal/analysis): made from a ride's seconds (its stream)
// when the ride is saved, kept with it, made again when the analysis improves; and the rider's
// fitness from all of their analysed rides.

const (
	streamLimit      = 8 << 20  // a stream as uploaded (gzip)
	streamUnzipLimit = 40 << 20 // and opened (48 hours of every column is about 28 MB)
	modelWindow      = 90 * 24 * time.Hour
	// recoveryReads: the most ride streams one recovery fit reads.
	recoveryReads = 30
	changeWindow  = 42 * 24 * time.Hour // what changed: the model now against six weeks ago
	pmcWindow     = 180 * 24 * time.Hour
)

// streamWait: how long a ride's save waits for a place to open its stream (Server.streams);
// finalWait, its final save's (no later save brings the seconds then), so that it answers within
// the 30 s the game server's proxy and this server give a call; saveTimeout: the save itself, which
// goes on if the call is cut (the ride is in hand).
const (
	streamWait  = 15 * time.Second
	saveTimeout = 25 * time.Second
)

var finalWait = 20 * time.Second

// streamBusy: why a ride was saved without its analysis this time.
const streamBusy = "Busy: the analysis comes with the ride's next save."

// streamingAccounts: the accounts with a stream open (one at a time each).
type streamingAccounts struct {
	mu  sync.Mutex
	ids map[string]bool
}

func (a *streamingAccounts) take(id string) bool {
	a.mu.Lock()
	defer a.mu.Unlock()
	if a.ids[id] {
		return false
	}
	if a.ids == nil {
		a.ids = map[string]bool{}
	}
	a.ids[id] = true
	return true
}

func (a *streamingAccounts) give(id string) {
	a.mu.Lock()
	defer a.mu.Unlock()
	delete(a.ids, id)
}

// openStream decompresses and checks a stream as uploaded.
func openStream(gz []byte) (analysis.Stream, error) {
	zr, err := gzip.NewReader(bytes.NewReader(gz))
	if err != nil {
		return analysis.Stream{}, errors.New("The ride's seconds are not gzip.")
	}
	data, err := io.ReadAll(io.LimitReader(zr, streamUnzipLimit+1))
	if err != nil {
		return analysis.Stream{}, errors.New("The ride's seconds could not be read.")
	}
	if len(data) > streamUnzipLimit {
		return analysis.Stream{}, errors.New("The ride's seconds are too large.")
	}
	return analysis.ParseStream(data)
}

// readStream reads the upload's ride stream ("stream", gzip): the stream and its bytes, or why not
// (false: none sent, an older client). The caller holds s.streams while it is open.
func readStream(r *http.Request) (*analysis.Stream, []byte, any) {
	file, header, err := r.FormFile("stream")
	if err != nil {
		return nil, nil, false
	}
	defer file.Close()
	if header.Size > streamLimit {
		return nil, nil, "The ride's seconds are too large to analyse."
	}
	gz, err := io.ReadAll(io.LimitReader(file, streamLimit))
	if err != nil {
		return nil, nil, "The ride's seconds could not be read."
	}
	// A browser without CompressionStream sends the JSON as it is: kept compressed, as every stream.
	if len(gz) > 0 && gz[0] == '{' {
		var buf bytes.Buffer
		zw := gzip.NewWriter(&buf)
		zw.Write(gz)
		zw.Close()
		gz = buf.Bytes()
	}
	st, err := openStream(gz)
	if err != nil {
		return nil, nil, err.Error()
	}
	return &st, gz, nil
}

// saveStream keeps a saved ride's stream and analyses it. A stream that fails doesn't fail the
// ride: the ride is saved, and the reason comes back instead of the analysis.
func (s *Server) saveStream(ctx context.Context, u store.User, ride store.Ride, st analysis.Stream, gz []byte) any {
	if err := s.opt.Store.SaveRideStream(ctx, ride.ID, st.Version, gz); err != nil {
		return "The ride's seconds could not be kept."
	}
	if _, err := s.analyzeRide(ctx, u, ride.ID, ride.StartedAt, st); err != nil {
		return "The ride could not be analysed."
	}
	return true
}

// analyze works a ride out (analysis.Analyze; a test makes it fail).
var analyze = analysis.Analyze

// analyzeRide analyses a ride's stream with the rider's power model (from the rides before it) and
// keeps the result.
func (s *Server) analyzeRide(ctx context.Context, u store.User, rideID string, startedAt int64, st analysis.Stream) (analysis.Analysis, error) {
	opt := analysis.Options{Now: s.now()}
	if m := s.riderModel(ctx, u.ID, startedAt, rideID); m.OK {
		opt.CP, opt.WPrime = m.CP, m.WPrime
		opt.Recovery = s.riderRecovery(ctx, u.ID, m, startedAt, rideID).R
	}
	a := analyze(st, opt)
	curve, err := json.Marshal(a.Curve)
	if err != nil {
		return a, err
	}
	doc, err := json.Marshal(a)
	if err != nil {
		return a, err
	}
	return a, s.opt.Store.SaveAnalysis(ctx, rideID, analysis.AlgoVersion, a.Summary.Power.TSS, curve, doc)
}

// rideCurves reads the analysed rides' power curves, by ride.
// Only measured power makes the model, the FTP it offers and the best curves: a basic trainer's
// watts guessed from wheel speed (a few percent off, either way) would carry their error into the
// rider's FTP, and from there into every workout's targets (power bests leave them out too).
func rideCurves(loads []store.RideLoad, keep func(store.RideLoad) bool) map[string]analysis.RideCurve {
	curves := map[string]analysis.RideCurve{}
	for _, l := range loads {
		var c []analysis.MaxPoint
		if (l.Source == "measured" || l.Source == "mixed") && keep(l) && json.Unmarshal(l.Curve, &c) == nil && len(c) > 0 {
			curves[l.RideID] = analysis.RideCurve{At: time.UnixMilli(l.StartedAt), Curve: c}
		}
	}
	return curves
}

// riderModel is the rider's power model from their best efforts in the 90 days before `before`
// (Unix ms), leaving out the ride `except`.
func (s *Server) riderModel(ctx context.Context, userID string, before int64, except string) analysis.Model {
	loads, err := s.opt.Store.RideLoads(ctx, userID, before-modelWindow.Milliseconds())
	if err != nil {
		return analysis.Model{}
	}
	return analysis.FitModel(analysis.FitCurve(rideCurves(loads, func(l store.RideLoad) bool { return l.RideID != except && l.StartedAt < before })))
}

// riderRecovery is the rider's W′ recovery rate (analysis.Recovery) on their model, from their
// newest rides that ran W′ down in the 90 days before `before`, leaving out the ride `except`.
// The kept analyses pick the rides: on measured power, their balance at Skiba's rate under half
// of W′ (MinSkiba; an older analysis kept at a faster rate, or one with no balance, is read to
// see). Their streams are worked through again on today's model, at most recoveryReads of them;
// each ride's bound is kept (recoveryCache) until the ride or the model changes.
func (s *Server) riderRecovery(ctx context.Context, userID string, m analysis.Model, before int64, except string) analysis.Recovery {
	if !m.OK {
		return analysis.FitRecovery(nil)
	}
	list, err := s.opt.Store.RecentAnalyses(ctx, userID, before-modelWindow.Milliseconds())
	if err != nil {
		return analysis.FitRecovery(nil)
	}
	var bounds []float64
	read := 0
	for _, a := range list {
		if len(bounds) == analysis.RecoveryRides || read == recoveryReads {
			break
		}
		var kept struct {
			AnalyzedAt int64 `json:"analyzedAt"`
			Summary    struct {
				Power struct {
					Source string `json:"source"`
				} `json:"power"`
			} `json:"summary"`
			WBal *struct {
				WPrime, Min, Recovery float64
				MinSkiba              *float64
			} `json:"wbal"`
		}
		if a.RideID == except || a.StartedAt >= before || json.Unmarshal(a.Doc, &kept) != nil || kept.Summary.Power.Source != "measured" {
			continue
		}
		if w := kept.WBal; w != nil {
			low := w.Min
			if w.MinSkiba != nil {
				low = *w.MinSkiba
			} else if w.Recovery > 1 {
				low = math.Inf(-1) // kept at a faster rate, before MinSkiba: read it
			}
			if low > w.WPrime/2 {
				continue
			}
		}
		read++
		key := fmt.Sprintf("%s|%d|%g|%g", a.RideID, kept.AnalyzedAt, m.CP, m.WPrime)
		b, ok, hit := s.recovery.get(key)
		if !hit {
			var read bool
			if b, ok, read = s.readBound(ctx, userID, a.RideID, m); !read {
				continue
			}
			s.recovery.put(key, b, ok)
		}
		if ok {
			bounds = append(bounds, b)
		}
	}
	return analysis.FitRecovery(bounds)
}

// readBound reads one ride's stream for its bound on the rider's W′ recovery (false: it couldn't
// be read), holding one of s.reads while the stream is open. It holds nothing else meanwhile.
func (s *Server) readBound(ctx context.Context, userID, rideID string, m analysis.Model) (bound float64, ok, read bool) {
	select {
	case s.reads <- struct{}{}:
		defer func() { <-s.reads }()
	case <-ctx.Done():
		return 0, false, false
	}
	gz, _, err := s.opt.Store.RideStream(ctx, userID, rideID)
	if err != nil {
		return 0, false, false
	}
	st, err := openStream(gz)
	if err != nil {
		return 0, false, false
	}
	bound, ok = analysis.RecoveryBound(st, m.CP, m.WPrime)
	return bound, ok, true
}

// riderDurability is the rider's durability profile (analysis.BestDurability) from their rides
// analysed since `since` (Unix ms).
func (s *Server) riderDurability(ctx context.Context, userID string, since int64) analysis.DurabilityProfile {
	list, err := s.opt.Store.RecentAnalyses(ctx, userID, since)
	if err != nil {
		return analysis.BestDurability(nil)
	}
	rides := make([]analysis.RideDurability, 0, len(list))
	for _, a := range list {
		// Measured power's only, as the power profile's (a basic trainer's wheel-speed guess at 260 W
		// made all six durability tiles).
		var kept struct {
			Durability []analysis.DurabilityPoint `json:"durability"`
			Summary    struct {
				Power struct {
					Source string `json:"source"`
				} `json:"power"`
			} `json:"summary"`
		}
		if json.Unmarshal(a.Doc, &kept) == nil && len(kept.Durability) > 0 && (kept.Summary.Power.Source == "measured" || kept.Summary.Power.Source == "mixed") {
			rides = append(rides, analysis.RideDurability{Ride: a.RideID, At: a.StartedAt, Points: kept.Durability})
		}
	}
	return analysis.BestDurability(rides)
}

// Reanalyse makes again the analyses an older version of the analysis made (and any a kept
// stream has none of), oldest ride first so each is made on the rides before it, a little apart
// and off the requests: Ride Lab makes a ride's on view, but the fitness reads them all.
func (s *Server) Reanalyse(ctx context.Context) {
	list, err := s.opt.Store.OutdatedAnalyses(ctx, analysis.AlgoVersion)
	if err != nil {
		slog.Error("outdated analyses not listed", "error", err)
		return
	}
	made := 0
	for _, o := range list {
		if s.reanalyseOne(ctx, o) {
			made++
		}
		select {
		case <-ctx.Done():
			return
		case <-time.After(20 * time.Millisecond):
		}
	}
	if len(list) > 0 {
		slog.Info("analyses made again", "made", made, "outdated", len(list), "algo", analysis.AlgoVersion)
	}
}

// reanalyseOne makes one ride's analysis again. One whose analysis panics is logged with its stack
// and left as it was: no one recovers this goroutine's panic, and with a new analysis version (every
// stored ride made again at the start) one such ride would take the API down at every start.
func (s *Server) reanalyseOne(ctx context.Context, o store.OutdatedAnalysis) (made bool) {
	defer func() {
		if v := recover(); v != nil {
			slog.Error("analysis panicked", "ride", o.RideID, "error", v, "stack", string(debug.Stack()))
			made = false
		}
	}()
	gz, _, err := s.opt.Store.RideStream(ctx, o.UserID, o.RideID)
	if err != nil {
		return false
	}
	st, err := openStream(gz)
	if err != nil {
		return false
	}
	if _, err := s.analyzeRide(ctx, store.User{ID: o.UserID}, o.RideID, o.StartedAt, st); err != nil {
		slog.Error("analysis not made again", "ride", o.RideID, "error", err)
		return false
	}
	return true
}

// rideAnalysis is a ride's analysis: as kept, or made (again) from its stream when there is none
// yet or an older version of the analysis made it.
func (s *Server) rideAnalysis(w http.ResponseWriter, r *http.Request, u store.User) {
	id := r.PathValue("id")
	doc, algo, err := s.opt.Store.RideAnalysis(r.Context(), u.ID, id)
	if err == nil && algo == analysis.AlgoVersion {
		w.Header().Set("Content-Type", "application/json")
		w.Header().Set("Cache-Control", "no-store")
		w.Write(doc)
		return
	}
	if err != nil && !errors.Is(err, store.ErrNotFound) {
		s.fail(w, r, err)
		return
	}
	ride, err := s.opt.Store.Ride(r.Context(), u.ID, id)
	if errors.Is(err, store.ErrNotFound) {
		writeError(w, http.StatusNotFound, "not_found", "No such ride.")
		return
	}
	if err != nil {
		s.fail(w, r, err)
		return
	}
	// Its stream is opened in turn (s.views): the recovery's reads (s.reads) are taken inside.
	select {
	case s.views <- struct{}{}:
		defer func() { <-s.views }()
	case <-r.Context().Done():
		return
	}
	gz, _, err := s.opt.Store.RideStream(r.Context(), u.ID, id)
	if errors.Is(err, store.ErrNotFound) {
		writeError(w, http.StatusNotFound, "no_analysis", "This ride was saved before ride analysis existed: ride again to see yours.")
		return
	}
	if err != nil {
		s.fail(w, r, err)
		return
	}
	st, err := openStream(gz)
	if err != nil {
		writeError(w, http.StatusUnprocessableEntity, "bad_stream", err.Error())
		return
	}
	a, err := s.analyzeRide(r.Context(), u, id, ride.StartedAt, st)
	if err != nil {
		s.fail(w, r, err)
		return
	}
	writeJSON(w, http.StatusOK, a)
}

// fitness is the rider's fitness from their analysed rides: the best power curve of the last 90
// days and of all their rides, the power model fitted to the 90 days', and fitness, fatigue and
// form day by day over the last 180 days. ?tz=: the rider's offset from UTC in minutes (east
// positive), so a day is their day.
func (s *Server) fitness(w http.ResponseWriter, r *http.Request, u store.User) {
	tz, _ := strconv.Atoi(r.URL.Query().Get("tz"))
	loc := riderZone(r.URL.Query().Get("zone"), tz)
	now := s.now()
	loads, err := s.opt.Store.RideLoads(r.Context(), u.ID, 0)
	if err != nil {
		s.fail(w, r, err)
		return
	}
	// ?except=<client id>: the fitness without one ride (the ride summary's bests leave out the
	// ride it sums up, which the account has had since its first autosave).
	exceptRide := ""
	if except := r.URL.Query().Get("except"); except != "" {
		kept := loads[:0:0]
		for _, l := range loads {
			if l.ClientID == except {
				exceptRide = l.RideID
				continue
			}
			kept = append(kept, l)
		}
		loads = kept
	}
	since := now.Add(-modelWindow).UnixMilli()
	curves90 := rideCurves(loads, func(l store.RideLoad) bool { return l.StartedAt >= since })
	best90 := analysis.BestCurve(curves90)
	local := now.In(loc)
	model := analysis.FitModel(analysis.FitCurve(curves90))
	facts := s.riderFacts(r.Context(), u.ID)
	dl := riderDayLoads(loads, facts, model, s.riderHRMax(r.Context(), u.ID), loc, now)
	allCurves := rideCurves(loads, func(store.RideLoad) bool { return true })
	out := map[string]any{
		"rides": len(loads),
		// Rides with power (a curve): what "your best" is over (keyboard rides have none).
		"powerRides": len(allCurves),
		// Rides with power of any kind, those the plan let go too: none, and the load is the
		// keyboard's (none), not a missing FTP's.
		"powerLoads": powerLoads(loads),
		// Rides with power in the load's six weeks that carry no load: no FTP was set for them, and
		// neither the model's FTP nor a heart rate against a max set could stand in.
		"noLoad":     dl.none,
		"curve90":    best90,
		"curveAll":   analysis.BestCurve(allCurves),
		"model":      model,
		"recovery":   s.riderRecovery(r.Context(), u.ID, model, now.UnixMilli()+1, exceptRide),
		"durability": s.riderDurability(r.Context(), u.ID, since),
		"riding":     riderRiding(facts, now, exceptRide),
		"pmc":        analysis.PMC(dl.days, local.Add(-pmcWindow), local),
	}
	// The six weeks' rides whose load stood in for an FTP: from the model's (model) or the heart (hr).
	if len(dl.from) > 0 {
		out["loadFrom"] = dl.from
	}
	// What changed: the model as it stood six weeks ago against today's, each number marked when
	// the change is past both fits' error (two standard errors of the difference).
	then := now.Add(-changeWindow)
	thenFrom, thenMs := then.Add(-modelWindow).UnixMilli(), then.UnixMilli()
	before := analysis.FitModel(analysis.FitCurve(rideCurves(loads, func(l store.RideLoad) bool { return l.StartedAt >= thenFrom && l.StartedAt < thenMs })))
	if c := modelChange(before, model, thenMs); c != nil {
		out["change"] = c
	}
	writeJSON(w, http.StatusOK, out)
}

// riderFacts is the rider's analysed rides' summaries and zones by ride id (store.RideSummaries:
// not the series); none when they can't be read.
func (s *Server) riderFacts(ctx context.Context, userID string) map[string]analysis.RideFacts {
	out := map[string]analysis.RideFacts{}
	list, err := s.opt.Store.RideSummaries(ctx, userID)
	if err != nil {
		return out
	}
	for _, l := range list {
		f := analysis.RideFacts{At: time.UnixMilli(l.StartedAt)}
		if json.Unmarshal(l.Summary, &f.Summary) == nil && json.Unmarshal(l.Zones, &f.Zones) == nil {
			out[l.RideID] = f
		}
	}
	return out
}

// riderHRMax is the max heart rate the rider set (their synced op:hrMax), 0 without one: a max
// guessed from rides would only be the highest reached, and a low one makes every ride read harder.
func (s *Server) riderHRMax(ctx context.Context, userID string) float64 {
	doc, _, err := s.opt.Store.Preferences(ctx, userID)
	if err != nil {
		return 0
	}
	var prefs map[string]string
	if json.Unmarshal([]byte(doc), &prefs) != nil {
		return 0
	}
	v, err := strconv.ParseFloat(prefs["op:hrMax"], 64)
	if err != nil || v < 120 || v > 230 {
		return 0
	}
	return v
}

// riderRiding is how the rider rides, from every analysed ride of theirs (analysis.RidingFrom),
// leaving out `except` (as the fitness does).
func riderRiding(facts map[string]analysis.RideFacts, now time.Time, except string) analysis.Riding {
	list := make([]analysis.RideFacts, 0, len(facts))
	for id, f := range facts {
		if id != except {
			list = append(list, f)
		}
	}
	return analysis.RidingFrom(list, now)
}

// dayLoads is each ride's day and training load: its own TSS, else, no FTP set for it, its load
// from the model's FTP or the rider's heart rate (analysis.FallbackLoad). Of the last six weeks'
// rides: how many took each stand-in, and how many with power still carry no load.
type dayLoads struct {
	days []analysis.DayLoad
	from map[string]int
	none int
}

func riderDayLoads(loads []store.RideLoad, facts map[string]analysis.RideFacts, model analysis.Model, hrMax float64, loc *time.Location, now time.Time) dayLoads {
	eftp := 0.0
	if model.OK {
		eftp = model.EFTP
	}
	recent := now.Add(-42 * 24 * time.Hour).UnixMilli()
	out := dayLoads{days: make([]analysis.DayLoad, 0, len(loads)), from: map[string]int{}}
	for _, l := range loads {
		tss := l.TSS
		if tss <= 0 {
			from := ""
			if f, ok := facts[l.RideID]; ok {
				tss, from = analysis.FallbackLoad(f.Summary, eftp, hrMax)
			} else if kept(l) {
				// A ride the plan let go: from what was kept of it (its power; no heart rate is kept).
				tss, from = analysis.FallbackLoad(analysis.Summary{MovingS: l.Seconds, Power: analysis.Power{Source: l.Source, NP: l.NP, S: int(l.Seconds)}}, eftp, 0)
			}
			if l.StartedAt >= recent {
				if from != "" {
					out.from[from]++
				} else if hasPower(l) {
					out.none++
				}
			}
		}
		out.days = append(out.days, analysis.DayLoad{Day: time.UnixMilli(l.StartedAt).In(loc), TSS: tss})
	}
	return out
}

// modelChange: the model then against now (both fitted), each number marked beyond when the change
// is past both fits' error (two standard errors of the difference); nil without both.
func modelChange(then, now analysis.Model, since int64) map[string]any {
	if !then.OK || !now.OK {
		return nil
	}
	// Beyond both models' error and the days' spread each (Model.DaySpread): from the fit's error
	// alone, a rider who didn't change, on a few per cent better or worse days, read "up 33 W".
	beyond := func(a, b, seA, seB, dayA, dayB float64) bool {
		return math.Abs(b-a) > 2*math.Sqrt(seA*seA+seB*seB+dayA*dayA+dayB*dayB)
	}
	thenCP, thenWP := then.DaySpread()
	nowCP, nowWP := now.DaySpread()
	return map[string]any{
		"since":  since,
		"cp":     map[string]any{"from": then.CP, "to": now.CP, "beyond": beyond(then.CP, now.CP, then.CPSEE, now.CPSEE, thenCP, nowCP)},
		"wPrime": map[string]any{"from": then.WPrime, "to": now.WPrime, "beyond": beyond(then.WPrime, now.WPrime, then.WPrimeSEE, now.WPrimeSEE, thenWP, nowWP)},
	}
}

// todayWindow is how far back the companion's pick looks.
const todayWindow = 28 * 24 * time.Hour

// todayRide is a ride as the companion's pick reads it (client todayPick.ts, world/rideLog.ts):
// the browser's id for it (the same ride logged on the device is one ride), when it ended (Unix ms),
// its moving time (s), normalized power and the FTP it was analysed against (W), how much of it was
// on measured power (0 or 1 here: its main source), and the session.
type todayRide struct {
	ID       string  `json:"id"`
	At       int64   `json:"at"`
	Time     int64   `json:"time"`
	NP       float64 `json:"np,omitempty"`
	FTP      float64 `json:"ftp,omitempty"`
	Measured float64 `json:"measured"`
	Session  string  `json:"session,omitempty"`
}

// today is the rider's analysed rides of the last four weeks, newest first, for the pick each of
// their devices makes from the same rides (the same pick on the laptop and the phone).
func (s *Server) today(w http.ResponseWriter, r *http.Request, u store.User) {
	list, err := s.opt.Store.RecentAnalyses(r.Context(), u.ID, s.now().Add(-todayWindow).UnixMilli())
	if err != nil {
		s.fail(w, r, err)
		return
	}
	rides := []todayRide{}
	for _, a := range list {
		var doc analysis.Analysis
		if json.Unmarshal(a.Doc, &doc) != nil {
			continue
		}
		p := doc.Summary.Power
		ride := todayRide{ID: a.ClientID, At: a.StartedAt + a.MovingS*1000, Time: a.MovingS, Session: doc.Session}
		if p.Source == "measured" {
			ride.Measured, ride.NP, ride.FTP = 1, p.NP, p.FTP
		}
		rides = append(rides, ride)
	}
	w.Header().Set("Cache-Control", "no-store")
	writeJSON(w, http.StatusOK, map[string]any{"rides": rides})
}

// recoveryCache keeps each ride's bound on its rider's recovery rate (analysis.RecoveryBound) by
// ride, analysis time and model, so a fitness or an upload reads only the streams that changed.
type recoveryCache struct {
	mu sync.Mutex
	m  map[string]cachedBound
}

type cachedBound struct {
	b  float64
	ok bool
}

// recoveryCacheMax: past this many, the cache starts again (a bound is a few bytes).
const recoveryCacheMax = 20000

func (c *recoveryCache) get(key string) (float64, bool, bool) {
	c.mu.Lock()
	defer c.mu.Unlock()
	v, hit := c.m[key]
	return v.b, v.ok, hit
}

func (c *recoveryCache) put(key string, b float64, ok bool) {
	c.mu.Lock()
	defer c.mu.Unlock()
	if c.m == nil || len(c.m) >= recoveryCacheMax {
		c.m = map[string]cachedBound{}
	}
	c.m[key] = cachedBound{b, ok}
}

// noLoad counts the rides with power in the six weeks fitness reads that carry no training load
// (TSS): ridden with no FTP set, they add nothing, and fitness, fatigue and form read low for it.
// hasPower: the ride had power to make a curve from (a keyboard ride has none).
func hasPower(l store.RideLoad) bool {
	if kept(l) {
		return l.Source == "measured" || l.Source == "mixed" || l.Source == "estimated"
	}
	var c []analysis.MaxPoint
	return json.Unmarshal(l.Curve, &c) == nil && len(c) > 0
}

// kept: a ride the plan let go, of which only its load is kept (store.RideLoads).
func kept(l store.RideLoad) bool { return strings.HasPrefix(l.RideID, "kept:") }

// powerLoads counts the rides with power from a trainer or a power meter (measured, mixed or
// estimated), those the plan let go too.
func powerLoads(loads []store.RideLoad) int {
	n := 0
	for _, l := range loads {
		if l.Source == "measured" || l.Source == "mixed" || l.Source == "estimated" {
			n++
		}
	}
	return n
}
