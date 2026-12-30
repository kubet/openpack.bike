package api

import (
	"context"
	"encoding/binary"
	"encoding/json"
	"errors"
	"io"
	"math"
	"net/http"
	"regexp"
	"strconv"
	"strings"
	"time"
	"unicode/utf8"

	"openpack/backend/internal/analysis"
	"openpack/backend/internal/auth"
	"openpack/backend/internal/game"
	"openpack/backend/internal/progress"
	"openpack/backend/internal/store"
)

func (s *Server) me(w http.ResponseWriter, r *http.Request, u store.User) {
	totals, err := s.opt.Store.Totals(r.Context(), u.ID)
	if err != nil {
		s.fail(w, r, err)
		return
	}
	// The routes ridden whole (game/routes.go): their badges, and their XP in the level.
	routes, err := s.opt.Store.RouteBadges(r.Context(), u.ID)
	if err != nil {
		s.fail(w, r, err)
		return
	}
	routeXP := int64(0)
	for _, b := range routes {
		routeXP += b.XP
	}
	p := progress.Compute(progress.Totals{Rides: totals.Rides, MovingS: totals.MovingS, DistanceM: totals.DistanceM, ClimbM: totals.ClimbM,
		StreakWeeks: progress.CurrentStreak(totals.StreakWeeks, totals.LastWeek, s.now().Add(time.Duration(totals.TZOffsetMin)*time.Minute)), BestStreak: totals.BestStreak, RouteXP: routeXP, Measured: totals.Badge})
	// The weekly goal's riding: the rides pedalled in the last 8 days, for the game to count from
	// the rider's own Monday (their time zone is the game's, not the server's). The keyboard's don't.
	week, err := s.opt.Store.MeasuredSince(r.Context(), u.ID, s.now().Add(-8*24*time.Hour).UnixMilli())
	if err != nil {
		s.fail(w, r, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"user": u, "plan": s.plan(u), "totals": totals, "progress": p, "routes": routes, "week": week})
}

func (s *Server) patchMe(w http.ResponseWriter, r *http.Request, u store.User) {
	var body struct {
		Name string `json:"name"`
	}
	if !readJSON(w, r, &body) {
		return
	}
	name, err := auth.CleanName(body.Name)
	if err != nil {
		writeError(w, http.StatusBadRequest, "bad_name", err.Error())
		return
	}
	if err := s.opt.Store.SetUserName(r.Context(), u.ID, name); err != nil {
		s.fail(w, r, err)
		return
	}
	u.Name = name
	writeJSON(w, http.StatusOK, map[string]any{"user": u})
}

// deleteMe removes the account and all it keeps; the rider must type their email to confirm.
func (s *Server) deleteMe(w http.ResponseWriter, r *http.Request, u store.User) {
	var body struct {
		ConfirmEmail string `json:"confirmEmail"`
	}
	if !readJSON(w, r, &body) {
		return
	}
	if !strings.EqualFold(strings.TrimSpace(body.ConfirmEmail), u.Email) {
		writeError(w, http.StatusBadRequest, "confirm_email", "Type your account's email to confirm.")
		return
	}
	s.stravaLetGo(r.Context(), u.ID)
	if err := s.opt.Store.DeleteUser(r.Context(), u.ID); err != nil {
		s.fail(w, r, err)
		return
	}
	s.clearCookie(w)
	w.WriteHeader(http.StatusNoContent)
}

// ---- Preferences: one JSON object the client owns, with a version for safe concurrent edits.

const prefsLimit = 32 << 10

func (s *Server) getPreferences(w http.ResponseWriter, r *http.Request, u store.User) {
	doc, version, err := s.opt.Store.Preferences(r.Context(), u.ID)
	if err != nil {
		s.fail(w, r, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"preferences": json.RawMessage(doc), "version": version})
}

func (s *Server) putPreferences(w http.ResponseWriter, r *http.Request, u store.User) {
	var body struct {
		Preferences json.RawMessage `json:"preferences"`
		Version     int64           `json:"version"`
	}
	if !readJSON(w, r, &body) {
		return
	}
	doc := strings.TrimSpace(string(body.Preferences))
	if !strings.HasPrefix(doc, "{") || len(doc) > prefsLimit {
		writeError(w, http.StatusBadRequest, "bad_preferences", "Preferences must be a JSON object under 32 KB.")
		return
	}
	version, err := s.opt.Store.PutPreferences(r.Context(), u.ID, doc, body.Version)
	if errors.Is(err, store.ErrConflict) {
		writeJSON(w, http.StatusConflict, map[string]any{"error": map[string]string{"code": "version_conflict", "message": "Preferences changed on another device. Load them and apply your change again."}, "version": version})
		return
	}
	if err != nil {
		s.fail(w, r, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"version": version})
}

// ---- Rides: a summary plus the ride's FIT file, uploaded together as multipart/form-data
// ("ride": the summary JSON, "fit": the file, and optionally "stream": its seconds for the analysis,
// analysis.go). Saving the same clientId again replaces it.

var clientIDPattern = regexp.MustCompile(`^[A-Za-z0-9_.:-]{1,64}$`)

// rideInput is what the client says about a ride; id, size, times and expiry are the server's.
type rideInput struct {
	ClientID  string  `json:"clientId"`
	RouteKey  string  `json:"routeKey"`
	RouteName string  `json:"routeName"`
	StartedAt int64   `json:"startedAt"`
	MovingS   int64   `json:"movingSeconds"`
	DistanceM float64 `json:"distanceMeters"`
	ClimbM    float64 `json:"climbMeters"`
	EnergyKJ  float64 `json:"energyKilojoules"`
	Laps      int64   `json:"laps"`
	// The intervals.icu planned workout it followed (event id), if any.
	PlannedEvent string `json:"plannedEvent,omitempty"`
	// TZOffsetMin: the rider's UTC offset as the ride began (minutes east; 0: UTC): its week.
	TZOffsetMin int64 `json:"tzOffsetMin,omitempty"`
	// The races it held, as the game recorded them (checkRaces).
	Races []raceResult `json:"races,omitempty"`
}

// raceResult: a race in a ride as the game recorded it for the rider (rideRecorder.ts RaceResult).
type raceResult struct {
	At       int64   `json:"at"`
	Distance float64 `json:"distance"`
	TimeMs   float64 `json:"timeMs"`
	Place    int     `json:"place"`
	Of       int     `json:"of"`
	Category string  `json:"category"`
	Verdict  string  `json:"verdict,omitempty"`
	// TT: a time trial (no one drafting).
	TT bool `json:"tt,omitempty"`
}

// checkRaces: up to 20 races from the ride's start to now (a day's slack), each a real distance, time and place in a
// category the rooms have, with a verdict they give.
func checkRaces(races []raceResult, startedAt, now int64) string {
	if len(races) > 20 {
		return "A ride holds at most 20 races."
	}
	for _, r := range races {
		switch {
		// A ride continued from "Your rides" may race days after it began.
		case r.At < startedAt-86_400_000 || r.At > now+86_400_000:
			return "A race's start is outside its ride."
		case !(r.Distance >= raceMinM && r.Distance <= raceMaxM) || !(r.TimeMs > 0 && r.TimeMs <= 4*3_600_000):
			return "A race's distance or time is not one a race has."
		case r.Of < 1 || r.Of > 1000 || r.Place < 0 || r.Place > r.Of:
			return "A race's place is not one of its riders'."
		case r.Category != "trainer" && r.Category != "kb":
			return "A race's category is trainer or kb."
		case r.Verdict != "" && r.Verdict != "verified" && r.Verdict != "unmeasured" && r.Verdict != "estimated" && r.Verdict != "flagged":
			return "A race's verdict is not one the rooms give."
		}
	}
	return ""
}

var plannedEventID = regexp.MustCompile(`^[0-9]{1,20}$`)

// minMeasuredShare: a ride is measured from 90 % of its pedalled seconds on a trainer or power meter
// (as a lap record is: a few keyboard seconds while a sensor reconnects leave it so).
const minMeasuredShare = analysis.MinMeasuredShare

func (s *Server) saveRide(w http.ResponseWriter, r *http.Request, u store.User) {
	// A ride saves itself every few minutes as it goes on: 30 a minute per account is far past that.
	if !s.uploads.Allow(u.ID, s.now()) {
		writeError(w, http.StatusTooManyRequests, "slow_down", "Too many rides saved at once: try again in a minute.")
		return
	}
	plan := s.plan(u)
	r.Body = http.MaxBytesReader(w, r.Body, plan.MaxRideBytes+jsonLimit+streamLimit)
	if err := r.ParseMultipartForm(plan.MaxRideBytes + jsonLimit + streamLimit); err != nil {
		var tooBig *http.MaxBytesError
		if errors.As(err, &tooBig) {
			writeError(w, http.StatusRequestEntityTooLarge, "ride_too_large", "This ride is larger than your plan allows ("+strconv.FormatInt(plan.MaxRideBytes>>10, 10)+" KB).")
			return
		}
		writeError(w, http.StatusBadRequest, "multipart_required", "Send the ride as multipart/form-data with 'ride' and 'fit'.")
		return
	}
	defer r.MultipartForm.RemoveAll()
	var in rideInput
	dec := json.NewDecoder(strings.NewReader(r.FormValue("ride")))
	dec.DisallowUnknownFields()
	if err := dec.Decode(&in); err != nil {
		writeError(w, http.StatusBadRequest, "bad_ride", "The ride summary is not valid JSON.")
		return
	}
	if in.PlannedEvent != "" && !plannedEventID.MatchString(in.PlannedEvent) {
		writeError(w, http.StatusBadRequest, "bad_ride", "The planned workout id is not valid.")
		return
	}
	if in.TZOffsetMin < -14*60 || in.TZOffsetMin > 14*60 {
		writeError(w, http.StatusBadRequest, "bad_ride", "The time zone offset is not one there is.")
		return
	}
	ride := store.Ride{ClientID: in.ClientID, RouteKey: in.RouteKey, RouteName: in.RouteName, StartedAt: in.StartedAt, MovingS: in.MovingS, DistanceM: in.DistanceM, ClimbM: in.ClimbM, EnergyKJ: in.EnergyKJ, Laps: in.Laps, PlannedEvent: in.PlannedEvent, TZOffsetMin: in.TZOffsetMin}
	if msg := checkRaces(in.Races, in.StartedAt, s.now().UnixMilli()); msg != "" {
		writeError(w, http.StatusBadRequest, "bad_ride", msg)
		return
	}
	if len(in.Races) > 0 {
		ride.Races, _ = json.Marshal(in.Races)
	}
	if msg := checkRide(ride, s.now()); msg != "" {
		writeError(w, http.StatusBadRequest, "bad_ride", msg)
		return
	}
	file, header, err := r.FormFile("fit")
	if err != nil {
		writeError(w, http.StatusBadRequest, "fit_required", "Attach the ride's FIT file as 'fit'.")
		return
	}
	defer file.Close()
	if header.Size > plan.MaxRideBytes {
		writeError(w, http.StatusRequestEntityTooLarge, "ride_too_large", "This ride is larger than your plan allows.")
		return
	}
	fit := make([]byte, header.Size)
	if _, err := io.ReadFull(file, fit); err != nil {
		writeError(w, http.StatusBadRequest, "bad_fit", "The FIT file could not be read.")
		return
	}
	if !isFIT(fit) {
		writeError(w, http.StatusBadRequest, "bad_fit", "The file is not a FIT activity file.")
		return
	}
	// An outdoor ride is a device's file of a ride outside: not a game's or an app's (the game's own
	// file of a keyboard ride, added as outdoor, counted as measured and went to the rider's apps).
	if ride.RouteKey == "outdoor" && fitVirtual(fit) {
		writeError(w, http.StatusBadRequest, "virtual_ride", "That file is a ride in a game or an app, not one ridden outside.")
		return
	}
	// Its seconds (optional; two streams open at a time, each tens of MB while it is): where its
	// power came from, and the ride's analysis. Keyboard riding is play (the owner, 2026-10-04): a
	// ride counts toward the badges and goes to the rider's apps only when 90 % of its pedalled
	// seconds were on a trainer or power meter, or it was ridden outdoors (an outdoor ride's file).
	// One stream an account at a time, and a place among the streams open within streamWait: else
	// the ride is saved without its seconds this time (the next save brings them), so one account's
	// uploads can't hold everyone else's saves.
	var st *analysis.Stream
	var gz []byte
	var analysed any = false
	if len(r.MultipartForm.File["stream"]) > 0 {
		// A ride's final save (the rider left it) has no next save to bring its seconds: it waits its
		// turn, its account's then a place, longer (finalWait, both waits in all) rather than leave the
		// analysis short. Past that, or with the rider gone, it is saved without them as any save is.
		final, limit := r.FormValue("final") == "1", streamWait
		if final {
			limit = finalWait
		}
		by := time.Now().Add(limit)
		took := s.streaming.take(u.ID)
		for !took && final && time.Now().Before(by) && r.Context().Err() == nil {
			time.Sleep(250 * time.Millisecond)
			took = s.streaming.take(u.ID)
		}
		if !took {
			analysed = streamBusy
		} else {
			defer s.streaming.give(u.ID)
			wait := time.NewTimer(max(0, time.Until(by)))
			select {
			case s.streams <- struct{}{}:
				wait.Stop()
				defer func() { <-s.streams }()
				st, gz, analysed = readStream(r)
			case <-wait.C:
				analysed = streamBusy
			case <-r.Context().Done():
				wait.Stop()
				analysed = streamBusy
			}
		}
	}
	// The ride arrived whole: it is saved even if the rider's connection went meanwhile.
	ctx, cancel := context.WithTimeout(context.WithoutCancel(r.Context()), saveTimeout)
	defer cancel()
	// (Its seconds, when they come, judge any ride: an outdoor one too.)
	ride.Measured = st != nil && analysis.MeasuredShare(*st) >= minMeasuredShare || st == nil && ride.RouteKey == "outdoor"
	// Its badges' part: the seconds on a trainer or power meter alone (up to a tenth of the pedalling
	// on the keyboard, a whole climb's, is play too), as shares of the ride's own sums.
	if ride.Measured && st != nil {
		p := analysis.MeasuredPart(*st)
		ride.Badge = &progress.Ridden{Rides: 1, MovingS: int64(math.Round(float64(ride.MovingS) * p.MovingS)), DistanceM: ride.DistanceM * p.DistanceM, ClimbM: ride.ClimbM * p.ClimbM}
	}
	// Saved without its seconds (none sent, or they couldn't be read): as it was found before.
	ride.KeepMeasured = st == nil && ride.RouteKey != "outdoor"
	saved, evicted, err := s.opt.Store.SaveRide(ctx, u.ID, ride, fit, plan.RideDays, plan.MaxRides)
	if err != nil {
		s.fail(w, r, err)
		return
	}
	// A finished ride (the rider left it) goes to their connected apps, once: one ridden here and
	// measured (an outdoor ride is already where its device sent it; one mostly unjudged waits).
	var queued int64
	if r.FormValue("final") == "1" && saved.Measured && !saved.Partial && ride.RouteKey != "outdoor" {
		if queued, err = s.opt.Store.QueueUploads(ctx, u.ID, saved.ID); err != nil {
			s.fail(w, r, err)
			return
		}
	}
	// The analysis: true when analysed, else why not.
	if st != nil {
		analysed = s.saveStream(ctx, u, saved, *st, gz)
	}
	writeJSON(w, http.StatusOK, map[string]any{"ride": saved, "removedOldRides": evicted, "uploadsQueued": queued, "analysis": analysed})
}

// checkRide returns what is wrong with a ride summary, or "".
func checkRide(r store.Ride, now time.Time) string {
	switch {
	case !clientIDPattern.MatchString(r.ClientID):
		return "clientId must be 1-64 letters, digits or _.:-"
	case r.RouteKey == "" || len(r.RouteKey) > 128 || r.RouteName == "" || utf8.RuneCountInString(r.RouteName) > 120:
		return "routeKey and routeName are required (routeName up to 120 characters)"
	case r.StartedAt < time.Date(2020, 1, 1, 0, 0, 0, 0, time.UTC).UnixMilli() || r.StartedAt > now.Add(24*time.Hour).UnixMilli():
		return "startedAt must be a Unix millisecond time from 2020 on"
	case r.MovingS < 0 || r.MovingS > 48*3600:
		return "movingSeconds must be between 0 and 48 hours"
	case r.DistanceM < 0 || r.DistanceM > 1_000_000 || r.ClimbM < 0 || r.ClimbM > 20_000 || r.EnergyKJ < 0 || r.EnergyKJ > 20_000 || r.Laps < 0 || r.Laps > 10_000:
		return "distance, climb, energy or laps is out of range"
	}
	return ""
}

// isFIT checks the FIT file header: 12- or 14-byte header, ".FIT" signature, and a data size that
// fits the file (data plus the 2-byte CRC).
// fitVirtual: the FIT activity says it was ridden in a game or an app (sub-sport 58, virtual
// activity, in its session, laps or sport), as the game's own files and other apps' do.
func fitVirtual(b []byte) bool {
	type def struct {
		global uint16
		fields [][2]byte // number, size
		extra  int       // developer fields' bytes
	}
	defs := map[byte]*def{}
	end := min(len(b), int(b[0])+int(binary.LittleEndian.Uint32(b[4:8])))
	for i := int(b[0]); i < end; {
		head := b[i]
		i++
		if head&0x80 == 0 && head&0x40 != 0 {
			// A definition: its local type's fields.
			if i+5 > end {
				return false
			}
			d := &def{}
			if b[i+1] == 1 {
				d.global = binary.BigEndian.Uint16(b[i+2:])
			} else {
				d.global = binary.LittleEndian.Uint16(b[i+2:])
			}
			n := int(b[i+4])
			i += 5
			if i+3*n > end {
				return false
			}
			for k := 0; k < n; k, i = k+1, i+3 {
				d.fields = append(d.fields, [2]byte{b[i], b[i+1]})
			}
			if head&0x20 != 0 {
				if i >= end {
					return false
				}
				nd := int(b[i])
				i++
				if i+3*nd > end {
					return false
				}
				for k := 0; k < nd; k, i = k+1, i+3 {
					d.extra += int(b[i+1])
				}
			}
			defs[head&0x0f] = d
			continue
		}
		// A message of a defined local type (a compressed timestamp's in bits 5–6).
		local := head & 0x0f
		if head&0x80 != 0 {
			local = (head >> 5) & 3
		}
		d := defs[local]
		if d == nil {
			return false
		}
		for _, f := range d.fields {
			if i+int(f[1]) > end {
				return false
			}
			// (Sub-sport: a session's field 6, a lap's 39, a sport message's 1.)
			sub := d.global == 18 && f[0] == 6 || d.global == 19 && f[0] == 39 || d.global == 12 && f[0] == 1
			if sub && f[1] == 1 && b[i] == 58 {
				return true
			}
			i += int(f[1])
		}
		i += d.extra
	}
	return false
}

func isFIT(b []byte) bool {
	if len(b) < 14 {
		return false
	}
	h := int(b[0])
	if (h != 12 && h != 14) || string(b[8:12]) != ".FIT" {
		return false
	}
	return h+int(binary.LittleEndian.Uint32(b[4:8]))+2 <= len(b)
}

func (s *Server) listRides(w http.ResponseWriter, r *http.Request, u store.User) {
	before, _ := strconv.ParseInt(r.URL.Query().Get("before"), 10, 64)
	limit, _ := strconv.Atoi(r.URL.Query().Get("limit"))
	if limit <= 0 || limit > 100 {
		limit = 30
	}
	rides, err := s.opt.Store.Rides(r.Context(), u.ID, before, limit)
	if err != nil {
		s.fail(w, r, err)
		return
	}
	ids := make([]string, len(rides))
	for i, ride := range rides {
		ids[i] = ride.ID
	}
	uploads, err := s.opt.Store.RideUploads(r.Context(), ids)
	if err != nil {
		s.fail(w, r, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"rides": rides, "uploads": uploads, "plan": s.plan(u)})
}

func (s *Server) getRide(w http.ResponseWriter, r *http.Request, u store.User) {
	ride, err := s.opt.Store.Ride(r.Context(), u.ID, r.PathValue("id"))
	if errors.Is(err, store.ErrNotFound) {
		writeError(w, http.StatusNotFound, "no_ride", "No such ride. It may have expired.")
		return
	}
	if err != nil {
		s.fail(w, r, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"ride": ride})
}

func (s *Server) getRideFIT(w http.ResponseWriter, r *http.Request, u store.User) {
	fit, err := s.opt.Store.RideFIT(r.Context(), u.ID, r.PathValue("id"))
	if errors.Is(err, store.ErrNotFound) {
		writeError(w, http.StatusNotFound, "no_ride", "No such ride. It may have expired.")
		return
	}
	if err != nil {
		s.fail(w, r, err)
		return
	}
	w.Header().Set("Content-Type", "application/vnd.ant.fit")
	w.Header().Set("Content-Disposition", `attachment; filename="openpack-`+r.PathValue("id")+`.fit"`)
	w.Write(fit)
}

func (s *Server) deleteRide(w http.ResponseWriter, r *http.Request, u store.User) {
	err := s.opt.Store.DeleteRide(r.Context(), u.ID, r.PathValue("id"))
	if errors.Is(err, store.ErrNotFound) {
		writeError(w, http.StatusNotFound, "no_ride", "No such ride.")
		return
	}
	if err != nil {
		s.fail(w, r, err)
		return
	}
	w.WriteHeader(http.StatusNoContent)
}

// ---- Friends: added by the friend code a rider shares; a request becomes a friendship when accepted.

func (s *Server) listFriends(w http.ResponseWriter, r *http.Request, u store.User) {
	list, err := s.opt.Store.Friends(r.Context(), u.ID)
	if err != nil {
		s.fail(w, r, err)
		return
	}
	// Where friends are riding right now, so the app can offer to join them.
	type friend struct {
		store.Friend
		Riding     string `json:"riding,omitempty"`
		RidingRoom string `json:"ridingRoom,omitempty"`
		// In a private ride with other people: its link is theirs to share (no join from here).
		RidingPrivate bool `json:"ridingPrivate,omitempty"`
	}
	friends := make([]friend, len(list.Friends))
	var riding map[string]game.Where
	if s.opt.Rooms != nil {
		ids := make([]string, len(list.Friends))
		for i, f := range list.Friends {
			ids[i] = f.ID
		}
		riding = s.opt.Rooms.Riding(ids)
	}
	for i, f := range list.Friends {
		friends[i] = friend{Friend: f, Riding: riding[f.ID].Map, RidingRoom: riding[f.ID].Room, RidingPrivate: riding[f.ID].Private}
	}
	writeJSON(w, http.StatusOK, map[string]any{"friendCode": u.FriendCode, "friends": friends, "incoming": list.Incoming, "outgoing": list.Outgoing})
}

func (s *Server) addFriend(w http.ResponseWriter, r *http.Request, u store.User) {
	// A few requests a minute per account: a declined one can't be sent again and again.
	if !s.friendPace.Allow(u.ID, s.now()) {
		writeError(w, http.StatusTooManyRequests, "slow_down", "Too many friend requests at once: try again in a minute.")
		return
	}
	var body struct {
		FriendCode string `json:"friendCode"`
	}
	if !readJSON(w, r, &body) {
		return
	}
	other, err := s.opt.Store.UserByFriendCode(r.Context(), body.FriendCode)
	if errors.Is(err, store.ErrNotFound) {
		writeError(w, http.StatusNotFound, "no_rider", "No rider has that friend code.")
		return
	}
	if err != nil {
		s.fail(w, r, err)
		return
	}
	friends, err := s.opt.Store.RequestFriend(r.Context(), u.ID, other.ID, s.plan(u).MaxFriends)
	if s.friendError(w, r, err) {
		return
	}
	status := "requested"
	if friends {
		status = "friends"
	}
	writeJSON(w, http.StatusOK, map[string]any{"status": status, "rider": store.Friend{ID: other.ID, Name: other.Name, FriendCode: other.FriendCode}})
}

func (s *Server) acceptFriend(w http.ResponseWriter, r *http.Request, u store.User) {
	err := s.opt.Store.AcceptFriend(r.Context(), u.ID, r.PathValue("id"), s.plan(u).MaxFriends)
	if s.friendError(w, r, err) {
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"status": "friends"})
}

func (s *Server) removeFriend(w http.ResponseWriter, r *http.Request, u store.User) {
	err := s.opt.Store.RemoveFriend(r.Context(), u.ID, r.PathValue("id"))
	if s.friendError(w, r, err) {
		return
	}
	w.WriteHeader(http.StatusNoContent)
}

// friendError answers a friend operation's error, returning whether it did.
func (s *Server) friendError(w http.ResponseWriter, r *http.Request, err error) bool {
	switch {
	case err == nil:
		return false
	case errors.Is(err, store.ErrSelf):
		writeError(w, http.StatusBadRequest, "self", "That's your own friend code.")
	case errors.Is(err, store.ErrLimit):
		writeError(w, http.StatusForbidden, "friend_limit", "You've reached your plan's friend limit.")
	case errors.Is(err, store.ErrNotFound):
		writeError(w, http.StatusNotFound, "no_request", "There's no such friend or request.")
	default:
		s.fail(w, r, err)
	}
	return true
}
