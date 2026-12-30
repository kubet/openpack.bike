package game

import (
	"bytes"
	"cmp"
	"encoding/binary"
	"encoding/json"
	"errors"
	"log/slog"
	"math"
	"runtime/debug"
	"slices"
	"strconv"
	"sync"
	"sync/atomic"
	"time"
)

const (
	TickRate        = 20
	TickDT          = 1.0 / TickRate
	minSpeed        = 0.0
	maxSpeed        = 22.0
	maxCatchUpSteps = 10
	staleInputMs    = 2000
	celebrateMs     = 3500
	// rideOnGapMs: one ride on from a person to another this often at most.
	rideOnGapMs      = 30_000
	maxAppearanceLen = 4096
)

// Env is what a room needs of its route: computed by the game server from the route's curve
// (routeEnvironmentSamples) so this port never re-derives geometry.
type Env struct {
	Map       string    `json:"map"`
	Length    float64   `json:"length"`
	Closed    bool      `json:"closed"`
	Grades    []float64 `json:"grades"`
	Headwinds []float64 `json:"headwinds"`
	// Rollings: the surface's rolling resistance along the route, where it isn't tarmac all the way.
	Rollings []float64 `json:"rollings,omitempty"`
	// The pack's looks, by index: appearance and bike paint as the client draws them.
	Bots []Look `json:"bots"`
	// A pace partner's look.
	Pacer Look `json:"pacer"`
	// A private room (a shared link): the hub also sets it from the room's key.
	Private bool `json:"private,omitempty"`
	// The route's timed segments (sprints, climbs): their spans, for the official times.
	Segments []EnvSegment `json:"segments,omitempty"`
	// Catalog: the route is one of the catalog's (catalogRoutes.ts), whose badge a signed-in person
	// earns riding it whole (routes.go); nil on anyone's own route.
	Catalog *EnvCatalog `json:"catalog,omitempty"`
}

// EnvCatalog: a catalog route's climbing over a lap (m), as the route list shows it.
type EnvCatalog struct {
	Climb float64 `json:"climb"`
}

type Look struct {
	Appearance     json.RawMessage `json:"appearance"`
	BikeAppearance json.RawMessage `json:"bikeAppearance"`
}

// Conn is a person's connection; rooms queue messages on it and never block.
type Conn interface{ Send(msg []byte) }

// heldConn stands in for a racer's dropped connection while their place is held (Room.leave):
// still a person in the room, told nothing.
type heldConn struct{}

func (heldConn) Send([]byte) {}

// RaceHoldMs: a racer whose connection drops mid-race keeps their place (and their race) this
// long; back with the same seat key, they ride on in it.
const RaceHoldMs = 30_000

type packSeat struct {
	index int
	rider PackRider
	state PackState
}

type Rider struct {
	// chatterTokens / chatterAt: the token bucket for messages that make the room tell everyone.
	chatterTokens    float64
	chatterAt        int64
	chatterStarted   bool
	ID, Name, UserID string
	// Jersey: the segment jersey a signed-in person wears ("sprint", "kom"; "": none; jerseys.go).
	Jersey   string
	WeightKg float64
	// RaceKg: a signed-in person's weight for races (the highest their account stood at this
	// week, store.RaceWeight); their races ride and are judged at it when it is above WeightKg.
	RaceKg float64
	// wholeRoomDue: just joined; the next snapshot it gets is the whole room's.
	wholeRoomDue bool
	// Slot: its number in the room (the lowest free when it came); binary snapshots name riders by it.
	Slot int
	// binary: a person whose client takes binary snapshots (protocol v2, snapshotCodec.ts).
	binary bool
	// FTP (W): a person's, for a "match" pack.
	FTP  float64
	S, V float64
	// rollInTick: back at speed, segments begun before this tick are untimed (segmentRollInS).
	rollInTick   int64
	Lap          int
	Pedal, Brake float64
	Attack       bool
	Reserve      float64
	WattOverride *float64
	// TrainerPower: the watts the physics rides on a trainer (0 while it gives no reading).
	TrainerPower *float64
	// ReportedPower: the trainer power as reported, before the physics' 2500 W cap: what a race's
	// honest-numbers check judges (a reading over spikeW is a glitch or made up; the cap would hide it).
	// Nil without a reading (the signal gone, a sensor not yet heard): no measured power then, for the
	// gun, a race's or a segment's seconds or a route badge's metres (it was a measured 0 W).
	ReportedPower *float64
	Estimated     bool // trainer power estimated from wheel speed (a basic trainer)
	Cadence       *float64
	InputAt       int64
	Power, Draft  float64
	// Keep together: the force toward the group this tick (N), and whether the rider is in the
	// group kept together (riding: not held nor gone quiet), see computeTows.
	Tow     float64
	inGroup bool
	// sit: a keyboard rider's pedal this tick, eased to sit on the wheel ahead (computeSitIns).
	sit                  float64
	CelebrationUntil     int64
	Appearance, BikeLook json.RawMessage
	conn                 Conn
	// seat: the client's key for this ride (JoinInfo.Seat); heldUntil: the hold's end while a
	// dropped racer's place is held (0: not held).
	seat      string
	heldUntil int64
	pack      *packSeat
	pacer     *pacerSeat
	packWish  PackLevel
	// segments: the timed segments a person is on, by id (segments.go): a climb's top and the
	// descent after it may overlap, and each is timed on its own.
	segments map[string]*segmentEffort
	// rideOnsGiven: when this person last gave a ride on to each other one (ms).
	rideOnsGiven map[string]int64
	// measuredM: metres ridden on measured power (a trainer's or power meter's) in this room;
	// measuredAt: that count at the last line crossed (routes.go).
	measuredM, measuredAt float64
}

// pacerSeat: a rider's pace partner, holding wkg of its own (the owner's) weight.
type pacerSeat struct {
	owner string
	wkg   float64
}

// A pace partner starts this far ahead of its rider (m).
const pacerLeadM = 8.0

// Pace partners ride between these W/kg, set in 0.1 steps.
const (
	pacerMinWkg = 1.0
	pacerMaxWkg = 8.0
)

// PacerWkg is a requested pace clamped and rounded to 0.1, or -1 for none.
func PacerWkg(v *float64) float64 {
	if !finite(v) {
		return -1
	}
	return math.Round(math.Max(pacerMinWkg, math.Min(pacerMaxWkg, *v))*10) / 10
}

// JoinInfo is a person arriving, as the game server vouches for them.
type JoinInfo struct {
	ID, Name, UserID string
	// Where the rider is on a reconnect or a continued ride (route station m, laps the room counted).
	At   *At
	Pack PackLevel
	// The rider's weight (kg), fixed for the connection; nil: the default.
	WeightKg *float64
	// RaceKg: their weight for races (0: their own).
	RaceKg float64
	// Binary: the client takes binary snapshots (protocol v2).
	Binary bool
	// The rider's FTP (W), for a "match" pack; nil: the default.
	FTP *float64
	// A pace partner at this W/kg, brought back on a reconnect; nil: none.
	PacerWkg *float64
	// Start next to this account (joining a friend) when no station is given.
	Near string
	// Seat: the client's random key for this ride, the same on each reconnect: a connection with it
	// takes over the rider it is (a dropped racer's held place included) instead of adding another.
	Seat           string
	Appearance     json.RawMessage
	BikeAppearance json.RawMessage
	// Alone: a guest in a private room, who rides it alone (a group ride is for accounts): refused
	// (ErrNeedsAccount) where another person rides, unless coming back on a seat of theirs.
	Alone bool
}

type At struct {
	S   *float64 `json:"s"`
	Lap *float64 `json:"lap"`
	V   *float64 `json:"v"`
}

var ErrRetired = errors.New("room retired")

// ErrRoomFull: the room has as many people as it takes (Room.MaxPeople).
var ErrRoomFull = errors.New("room full")

// ErrNeedsAccount: a guest asked into a private room where another person rides (JoinInfo.Alone).
var ErrNeedsAccount = errors.New("needs an account")

type Room struct {
	// DevTools: development tools, jumps along the route ("teleport") and power set by hand
	// ("wattOverride", the debug panel's). Allowed on a development server (OPENPACK_DEV=1) and in
	// scripted runs; a jump never to a rider in a race. Elsewhere a rider's watts are their own.
	DevTools bool
	// Efforts: where a signed-in person's timed segments go (the boards); nil keeps none.
	Efforts func(SegmentEffort)
	// Routes: where a signed-in person's catalog routes ridden whole go (their badges); nil keeps none.
	Routes func(RouteDone)
	// Leaders: the route's segment leaders, for its jerseys (jerseys.go); nil: no jerseys.
	Leaders Leaders
	// MaxPeople: the most people the room takes (0: no limit); bots don't count.
	MaxPeople   int
	mu          sync.Mutex
	env         Env
	riders      []*Rider
	tick        int64
	startedAt   int64
	now         func() int64
	packEnabled bool
	// A private room (a shared link): newcomers start next to the group, not on the start line.
	private bool
	// A private room's riders chose to keep together (computeTows).
	together bool
	// The seats that rode in this private room (a guest may come back on theirs: JoinInfo.Alone).
	seatsSeen map[string]bool
	// badgeSeats: a signed-in rider's measured metres toward the line when their connection went,
	// by seat, for a while (badgeSeatMs): back on the seat they ride on with them (a Wi-Fi blip at
	// 1,800 m of a 2 km lap lost the route badge the game had shown them).
	badgeSeats *badgeSeats
	// A private room's group workout (groupMessage), the count of starts (its id), and its length
	// (s: it ends groupEndGraceS after it).
	group        *groupWorkout
	groupSeq     int64
	groupLengthS float64
	// The room's race: counting down, racing, or done (results kept a while).
	race    *raceState
	raceSeq int64
	// The pack the room rides with now; a change asked for while a race is on waits for its end.
	packLevel PackLevel
	packDue   bool
	stopped   bool
	stop      chan struct{}
	// crashed: a tick panicked (advance); the room has ended and its riders went to a new one.
	crashed atomic.Bool
	// The tick everyone was last sent everyone (sentFull: once at all).
	fullSnapTick int64
	sentFull     bool
	snapScratch  snapScratch
	// Where the tick loop's work is counted (the runner's load); nil counts nothing.
	meter *Meter
	// The scheduled ride this private room is (nil: none), and whether its race was called.
	event       *RoomEvent
	eventCalled bool
	// eventOut: the accounts who left its race on purpose: it isn't called with them again (Join puts
	// them back in).
	eventOut map[string]bool
	// called: the hub's scheduled races called (by room key and start), so one isn't called again by a
	// room made again for it; nil: no hub (tests).
	called *calledRaces
	key    string
	// jerseys: the jerseys now (account id → kind), from the leaders last looked at (segment id →
	// account id; jerseysSeen: looked at once); jerseyDue: a look asked for (watchJerseys).
	jerseys     map[string]string
	leaders     map[string]string
	jerseysSeen bool
	jerseyDue   chan struct{}
}

// NewRoom makes a room for env. now is the clock in Unix ms (time.Now in service; fixed in tests).
func NewRoom(env Env, now func() int64, packEnabled bool) *Room {
	if now == nil {
		now = func() int64 { return time.Now().UnixMilli() }
	}
	return &Room{env: env, now: now, startedAt: now(), packEnabled: packEnabled, private: env.Private, stop: make(chan struct{}), badgeSeats: &badgeSeats{}}
}

func (r *Room) closed() bool { return r.env.Closed }

// Start runs the tick loop until Stop: every 50 ms it runs the steps the clock owes (at most
// maxCatchUpSteps after a stall) and sends one snapshot.
func (r *Room) Start() {
	go func() {
		t := time.NewTicker(time.Second / TickRate)
		defer t.Stop()
		last, owed := time.Now(), 0.0
		for {
			select {
			case <-r.stop:
				return
			case now := <-t.C:
				owed = math.Min(owed+now.Sub(last).Seconds(), maxCatchUpSteps*TickDT)
				last = now
				steps := 0
				for owed >= TickDT {
					owed -= TickDT
					steps++
				}
				if !r.advance(steps) {
					return
				}
			}
		}
	}()
}

// advance runs the steps owed and sends one snapshot, under the room's lock. A panic in them ends
// this room alone, logged with its stack: no one recovers a goroutine's panic, so it took the whole
// process down, every room and the API with it. Its riders' connections close and they come back
// to a new room (the hub's), where they were. False: the room has ended.
func (r *Room) advance(steps int) (ok bool) {
	r.mu.Lock()
	defer r.mu.Unlock()
	defer func() {
		if v := recover(); v != nil {
			slog.Error("room crashed", "map", r.env.Map, "room", r.key, "error", v, "stack", string(debug.Stack()))
			r.crashed.Store(true)
			if !r.stopped {
				r.stopped = true
				close(r.stop)
			}
			for _, x := range r.riders {
				if c, ok := x.conn.(interface{ close() }); ok {
					go c.close()
				}
			}
			ok = false
		}
	}()
	work := time.Now()
	for range steps {
		r.simulate()
	}
	if steps > 0 {
		r.sendSnapshot()
	}
	r.meter.tick(time.Since(work))
	return true
}

// Stop ends the tick loop; later joins get ErrRetired.
func (r *Room) Stop() {
	r.mu.Lock()
	defer r.mu.Unlock()
	if !r.stopped {
		r.stopped = true
		close(r.stop)
	}
}

// Humans counts connected people (bots excluded).
func (r *Room) Humans() int {
	r.mu.Lock()
	defer r.mu.Unlock()
	return r.humans()
}

// humans: the people connected (a racer whose place is held isn't, and doesn't keep the room).
func (r *Room) humans() int {
	n := 0
	for _, x := range r.riders {
		if x.conn != nil && x.heldUntil == 0 {
			n++
		}
	}
	return n
}

// openToFriends: a private room a rider's friends may be sent into (Hub.Riding): a scheduled ride's,
// or one with no other person in it.
func (r *Room) openToFriends() bool {
	r.mu.Lock()
	defer r.mu.Unlock()
	return r.event != nil || r.humans() <= 1
}

// Counts reports people and bots riding, for lobby lists.
func (r *Room) Counts() (people, bots int) {
	r.mu.Lock()
	defer r.mu.Unlock()
	for _, x := range r.riders {
		if x.conn != nil {
			people++
		} else {
			bots++
		}
	}
	return
}

func (r *Room) find(id string) (int, *Rider) {
	for i, x := range r.riders {
		if x.ID == id {
			return i, x
		}
	}
	return -1, nil
}

// ---- Messages

type riderInfo struct {
	ID             string          `json:"id"`
	Name           string          `json:"name"`
	Appearance     json.RawMessage `json:"appearance,omitempty"`
	BikeAppearance json.RawMessage `json:"bikeAppearance,omitempty"`
	Slot           int             `json:"slot"`
	Jersey         string          `json:"jersey,omitempty"`
}

func info(x *Rider) riderInfo {
	return riderInfo{ID: x.ID, Name: x.Name, Appearance: x.Appearance, BikeAppearance: x.BikeLook, Slot: x.Slot, Jersey: x.Jersey}
}

// freeSlot is the lowest slot no rider in the room has.
func (r *Room) freeSlot() int {
	used := make(map[int]bool, len(r.riders))
	for _, x := range r.riders {
		used[x.Slot] = true
	}
	slot := 0
	for used[slot] {
		slot++
	}
	return slot
}

func encode(v any) []byte {
	b, _ := json.Marshal(v)
	return b
}

func (r *Room) broadcast(msg []byte) {
	for _, x := range r.riders {
		if x.conn != nil {
			x.conn.Send(msg)
		}
	}
}

func (r *Room) broadcastExcept(id string, msg []byte) {
	for _, x := range r.riders {
		if x.conn != nil && x.ID != id {
			x.conn.Send(msg)
		}
	}
}

// Join adds a person: others hear of them, they get the welcome, the pack settles, and they get
// the roster of everyone already riding.
func (r *Room) Join(conn Conn, j JoinInfo) (*Rider, error) {
	r.mu.Lock()
	defer r.mu.Unlock()
	if r.stopped {
		return nil, ErrRetired
	}
	// The same seat again (a reconnect, maybe before the old connection is known to be gone): the
	// rider it is, on this connection.
	if j.Seat != "" {
		for _, x := range r.riders {
			if x.seat == j.Seat && x.conn != nil {
				r.reseat(x, conn, j)
				return x, nil
			}
		}
	}
	if r.MaxPeople > 0 && r.humans() >= r.MaxPeople {
		return nil, ErrRoomFull
	}
	if j.Alone && r.humans() > 0 && (j.Seat == "" || !r.seatsSeen[j.Seat]) {
		return nil, ErrNeedsAccount
	}
	if j.Seat != "" && r.private {
		if r.seatsSeen == nil {
			r.seatsSeen = map[string]bool{}
		}
		r.seatsSeen[j.Seat] = true
	}
	if _, old := r.find(j.ID); old != nil {
		return nil, errors.New("rider already in the room")
	}
	closed, length := r.closed(), r.env.Length
	if !(length > 0) {
		length = 1
	}
	offset, lap := 0.0, 0
	if j.At != nil && j.At.S != nil && !math.IsNaN(*j.At.S) && !math.IsInf(*j.At.S, 0) {
		offset = RouteStation(*j.At.S, length, closed)
	}
	if closed && j.At != nil && j.At.Lap != nil && !math.IsNaN(*j.At.Lap) && !math.IsInf(*j.At.Lap, 0) {
		lap = int(math.Max(0, math.Min(100000, math.Floor(*j.At.Lap))))
	}
	// Back at the speed it had (a reconnect, a deploy): stopped dead, it lost 110 m in 40 s.
	v := 0.0
	if j.At != nil && j.At.V != nil && !math.IsNaN(*j.At.V) && !math.IsInf(*j.At.V, 0) {
		v = math.Max(0, math.Min(maxSpeed, *j.At.V))
	}
	// Joining a friend, or a private room's group: start just behind them, on their wheel.
	if j.At == nil {
		if leader := r.leaderFor(j.Near); leader != nil {
			// On a loop, a step back over the line is the lap before (none before the first: on the
			// line); a point-to-point route has none.
			offset, lap = RouteStation(leader.S-joinBehindM, length, closed), 0
			if closed {
				lap = leader.Lap
				if leader.S-joinBehindM < 0 && lap > 0 {
					lap--
				} else if leader.S-joinBehindM < 0 {
					offset = 0
				}
			}
		}
	}
	name := j.Name
	if rs := []rune(name); len(rs) > 24 {
		name = string(rs[:24])
	}
	if name == "" {
		id := j.ID
		if len(id) > 4 {
			id = id[:4]
		}
		name = "rider-" + id
	}
	// Brakes on until the first input: a rider still loading the world doesn't roll off downhill.
	x := &Rider{ID: j.ID, Name: name, UserID: j.UserID, wholeRoomDue: true, Slot: r.freeSlot(), binary: j.Binary, WeightKg: RiderKg(j.WeightKg), RaceKg: math.Min(MaxRiderKg, math.Max(0, j.RaceKg)), FTP: RiderFtp(j.FTP), S: offset, V: v, Lap: lap, Brake: 1, Reserve: ReserveJ, InputAt: r.now(),
		Appearance: boundedJSON(j.Appearance), BikeLook: boundedJSON(j.BikeAppearance), conn: conn}
	if v > 0 {
		x.Brake, x.rollInTick = 0, r.tick+segmentRollInS*TickRate
	}
	if ValidPackLevel(j.Pack) {
		x.packWish = j.Pack
	}
	x.seat = j.Seat
	if x.UserID != "" {
		x.Jersey = r.jerseys[x.UserID]
	}
	// Back on their seat: the metres they had ridden toward the line ride on with them (only metres
	// measured here count, so a seat back further up the road still falls short of the route).
	if b, ok := r.badgeSeats.take(r.env.Map, j.Seat); ok && j.Seat != "" {
		if b.userID == x.UserID && r.now()-b.at <= badgeSeatMs {
			x.measuredM = b.ridden
		}
	}
	r.placeOnSegments(x)
	r.riders = append(r.riders, x)
	r.broadcastExcept(x.ID, encode(map[string]any{"t": "join", "rider": info(x)}))
	conn.Send(encode(map[string]any{"t": "welcome", "id": x.ID, "slot": x.Slot, "trackLength": r.env.Length, "tickRate": TickRate}))
	// Their own jersey (what was: quiet): the roster others get has it, the rider's own welcome doesn't.
	if x.Jersey != "" {
		conn.Send(encode(map[string]any{"t": "jersey", "id": x.ID, "jersey": x.Jersey, "quiet": true}))
	}
	r.settlePack(x)
	r.setPacer(x, PacerWkg(j.PacerWkg))
	// Arriving in an event race's countdown: in it.
	r.joinEventRace(x)
	// A race counting down (or its results): the newcomer sees it, and can join in time.
	if r.race != nil {
		conn.Send(encode(map[string]any{"t": "race", "race": r.raceViewOf()}))
	}
	// Keep-together and the group workout as they are, off and none too: one back from a drop, or in
	// a room started anew, may still hold what was.
	conn.Send(encode(map[string]any{"t": "together", "on": r.together}))
	conn.Send(encode(map[string]any{"t": "group", "group": r.group}))
	for _, o := range r.riders {
		if o.ID != x.ID {
			conn.Send(encode(map[string]any{"t": "join", "rider": info(o)}))
		}
	}
	return x, nil
}

// A rider joining a friend starts this far behind them (m).
const joinBehindM = 4.0

// leaderFor is who a newcomer starts next to: the account they asked for, else in a private room
// its first rider riding (else its first); nil to start on the start line. One at the finish of a
// point-to-point route has no road left to share.
func (r *Room) leaderFor(near string) *Rider {
	closed, now := r.closed(), r.now()
	done := func(x *Rider) bool { return !closed && x.S >= r.env.Length }
	for _, x := range r.riders {
		if x.conn != nil && near != "" && x.UserID == near && !done(x) {
			return x
		}
	}
	if r.private {
		var first *Rider
		for _, x := range r.riders {
			if x.conn == nil || done(x) {
				continue
			}
			if x.Brake < 1 && now-x.InputAt <= staleInputMs {
				return x
			}
			if first == nil {
				first = x
			}
		}
		return first
	}
	return nil
}

// boundedJSON keeps a look only when it is a JSON object of reasonable size.
func boundedJSON(b json.RawMessage) json.RawMessage {
	b = bytes.TrimSpace(b)
	if len(b) == 0 || len(b) > maxAppearanceLen || b[0] != '{' || !json.Valid(b) {
		return nil
	}
	return b
}

// badgeSeat: what a rider had ridden toward the line on measured power when they went.
type badgeSeat struct {
	userID string
	ridden float64
	at     int64
}

// badgeSeatMs: how long a seat's metres toward the line are kept for its rider's return.
const badgeSeatMs = 10 * 60 * 1000

// badgeSeats: seats' metres toward the line by route, while their riders are away (badgeSeatMs).
// The hub's rooms share one: a rider alone in a room leaves it empty, retired a minute later
// (EmptyRoomAfter), and a seat may come back on another shard; kept in the room, a 90 s outage at
// 1,800 m of a 2 km lap lost the route badge (and its XP) the game had shown.
type badgeSeats struct {
	mu    sync.Mutex
	seats map[string]badgeSeat
}

func (s *badgeSeats) keep(route, seat string, b badgeSeat) {
	s.mu.Lock()
	defer s.mu.Unlock()
	for k, old := range s.seats {
		if b.at-old.at > badgeSeatMs {
			delete(s.seats, k)
		}
	}
	if s.seats == nil {
		s.seats = map[string]badgeSeat{}
	}
	if len(s.seats) < 10000 {
		s.seats[route+"\x00"+seat] = b
	}
}

func (s *badgeSeats) take(route, seat string) (badgeSeat, bool) {
	s.mu.Lock()
	defer s.mu.Unlock()
	b, ok := s.seats[route+"\x00"+seat]
	delete(s.seats, route+"\x00"+seat)
	return b, ok
}

// holdsSeat: a rider here with this seat that Join would take over.
func (r *Room) holdsSeat(seat string) bool {
	r.mu.Lock()
	defer r.mu.Unlock()
	for _, x := range r.riders {
		if x.seat == seat && x.conn != nil {
			return true
		}
	}
	return false
}

// reseat puts a rider on a new connection (the same seat): told what a newcomer is, as the rider
// they were; everyone else sees them ride on.
func (r *Room) reseat(x *Rider, conn Conn, j JoinInfo) {
	x.conn, x.heldUntil, x.binary, x.wholeRoomDue = conn, 0, j.Binary, true
	conn.Send(encode(map[string]any{"t": "welcome", "id": x.ID, "slot": x.Slot, "trackLength": r.env.Length, "tickRate": TickRate}))
	// Their own jersey (what was: quiet): the roster others get has it, the rider's own welcome doesn't.
	if x.Jersey != "" {
		conn.Send(encode(map[string]any{"t": "jersey", "id": x.ID, "jersey": x.Jersey, "quiet": true}))
	}
	r.settlePack(nil)
	if r.race != nil {
		conn.Send(encode(map[string]any{"t": "race", "race": r.raceViewOf()}))
	}
	// Keep-together and the group workout as they are, off and none too: one back from a drop, or in
	// a room started anew, may still hold what was.
	conn.Send(encode(map[string]any{"t": "together", "on": r.together}))
	conn.Send(encode(map[string]any{"t": "group", "group": r.group}))
	for _, o := range r.riders {
		if o.ID != x.ID {
			conn.Send(encode(map[string]any{"t": "join", "rider": info(o)}))
		}
	}
}

// Leave removes a person; returns how many people are left.
func (r *Room) Leave(id string) int {
	r.mu.Lock()
	defer r.mu.Unlock()
	r.leave(id, nil, false)
	return r.humans()
}

// LeaveConn is a connection ending: its rider leaves, unless another connection has taken them
// over (the same seat). Returns how many people are left connected.
func (r *Room) LeaveConn(id string, conn Conn) int {
	r.mu.Lock()
	defer r.mu.Unlock()
	r.leave(id, conn, false)
	return r.humans()
}

// leave takes a person out (conn: only while it is still theirs). A racer mid-race with a seat
// key is held instead (RaceHoldMs): still on the road and in the race, until back or the hold
// ends (gone: the room's tick takes them out then).
func (r *Room) leave(id string, conn Conn, holdOver bool) {
	i, x := r.find(id)
	if i < 0 || (conn != nil && x.conn != conn) {
		return
	}
	if !holdOver && x.seat != "" && x.heldUntil == 0 && r.racingUnfinished(id) {
		x.conn, x.heldUntil = heldConn{}, r.now()+RaceHoldMs
		x.Pedal, x.Brake, x.Attack = 0, 0, false
		return
	}
	r.riders = append(r.riders[:i], r.riders[i+1:]...)
	r.broadcast(encode(map[string]any{"t": "leave", "id": id}))
	r.dropRunner(id, false)
	if x.seat != "" && x.UserID != "" && x.measuredM > x.measuredAt {
		r.badgeSeats.keep(r.env.Map, x.seat, badgeSeat{userID: x.UserID, ridden: x.measuredM - x.measuredAt, at: r.now()})
	}
	// Their pace partner goes with them.
	r.removeRider("pacer-" + id)
	r.settlePack(nil)
	// A group workout's host gone: the next person in the room hosts it (none left: it ends).
	if r.group != nil && r.group.Host == id {
		var next *Rider
		for _, x := range r.riders {
			if x.conn != nil {
				next = x
				break
			}
		}
		if next != nil {
			g := *r.group
			g.Host = next.ID
			r.group = &g
		} else {
			r.group = nil
		}
		r.broadcast(encode(map[string]any{"t": "group", "group": r.group}))
	}
}

// removeRider takes a rider off the road and tells everyone; false when there was none.
func (r *Room) removeRider(id string) bool {
	i, _ := r.find(id)
	if i < 0 {
		return false
	}
	r.riders = append(r.riders[:i], r.riders[i+1:]...)
	r.broadcast(encode(map[string]any{"t": "leave", "id": id}))
	return true
}

// setPacer gives owner a pace partner: their weight and bike, just ahead, holding wkg exactly
// (wkg < 0: none). A new pace for one already riding changes it where it is.
func (r *Room) setPacer(owner *Rider, wkg float64) {
	id := "pacer-" + owner.ID
	if _, current := r.find(id); current != nil && wkg >= 0 {
		current.pacer.wkg = wkg
		current.Name = "Pacer " + strconv.FormatFloat(wkg, 'f', 1, 64)
		r.broadcast(encode(map[string]any{"t": "join", "rider": info(current)}))
		return
	}
	r.removeRider(id)
	if wkg < 0 {
		return
	}
	length := r.env.Length
	if !(length > 0) {
		length = 1
	}
	w := wkg * owner.WeightKg
	p := &Rider{ID: id, Slot: r.freeSlot(), Name: "Pacer " + strconv.FormatFloat(wkg, 'f', 1, 64), WeightKg: owner.WeightKg, FTP: owner.FTP,
		S: RouteStation(owner.S+pacerLeadM, length, r.closed()), V: owner.V, Lap: owner.Lap, Reserve: ReserveJ, WattOverride: &w, InputAt: r.now(),
		Appearance: r.env.Pacer.Appearance, BikeLook: r.env.Pacer.BikeAppearance, pacer: &pacerSeat{owner: owner.ID, wkg: wkg}}
	r.riders = append(r.riders, p)
	r.broadcast(encode(map[string]any{"t": "join", "rider": info(p)}))
}

// settlePack: the room rides with the pack its first person asked for (steady unless they chose),
// brought to where near rides; a new strength changes the bots on the road, not where they are.
// While a race is on its field rides as it lined up: a new choice (or host, or the host's FTP)
// takes effect at its end.
func (r *Room) settlePack(near *Rider) {
	var host *Rider
	all := append([]*Rider(nil), r.riders...)
	var pack []*Rider
	for _, x := range all {
		if host == nil && x.conn != nil {
			host = x
		}
		if x.pack != nil {
			pack = append(pack, x)
		}
	}
	if host != nil && r.raceLive() {
		r.packDue = true
		r.announcePack(all, host, r.packLevel)
		return
	}
	r.packDue = false
	level := PackOff
	if r.packEnabled && host != nil {
		level = PackSteady
		if host.packWish != "" {
			level = host.packWish
		}
	}
	hostWkg := PackFTP / DefaultRiderKg
	if host != nil {
		hostWkg = host.FTP / host.WeightKg
	}
	switch {
	case level == PackOff:
		r.dropPack()
	case len(pack) == 0:
		from := host
		if near != nil {
			from = near
		}
		r.spawnPack(level, from.S, hostWkg)
	default:
		for _, b := range pack {
			b.pack.rider = PackRiderAt(b.pack.index, level, hostWkg)
		}
	}
	r.packLevel = level
	r.announcePack(all, host, level)
}

// dropPack takes the pack riders out.
func (r *Room) dropPack() {
	for _, b := range append([]*Rider(nil), r.riders...) {
		if b.pack == nil {
			continue
		}
		i, _ := r.find(b.ID)
		r.riders = append(r.riders[:i], r.riders[i+1:]...)
		r.broadcast(encode(map[string]any{"t": "leave", "id": b.ID}))
		r.dropRunner(b.ID, false)
	}
}

// announcePack: every person hears which pack it is, and whose choice when not theirs.
func (r *Room) announcePack(all []*Rider, host *Rider, level PackLevel) {
	for _, x := range all {
		if x.conn == nil {
			continue
		}
		msg := map[string]any{"t": "pack", "level": level}
		if host != nil && x != host {
			msg["host"] = host.Name
		}
		x.conn.Send(encode(msg))
	}
}

func (r *Room) spawnPack(level PackLevel, from float64, hostWkg float64) {
	starts := PackStarts(r.env.Length, r.closed(), from)
	now := r.now()
	for i := range Pack {
		id := "pack-" + itoa(i)
		pr := PackRiderAt(i, level, hostWkg)
		s := 0.0
		if i < len(starts) {
			s = starts[i]
		}
		b := &Rider{ID: id, Slot: r.freeSlot(), Name: pr.Name, WeightKg: pr.WeightKg, FTP: pr.FTP, S: s, V: 6, Reserve: ReserveJ, InputAt: now,
			pack: &packSeat{index: i, rider: pr, state: NewPackState(i+1, float64(now-r.startedAt)/1000)}}
		if i < len(r.env.Bots) {
			b.Appearance, b.BikeLook = r.env.Bots[i].Appearance, r.env.Bots[i].BikeAppearance
		}
		r.riders = append(r.riders, b)
		r.broadcast(encode(map[string]any{"t": "join", "rider": info(b)}))
	}
}

func itoa(i int) string {
	if i < 10 {
		return string(rune('0' + i))
	}
	return itoa(i/10) + string(rune('0'+i%10))
}

// inbound is every client message's fields (C2S in src/shared/protocol.ts).
type inbound struct {
	T       string   `json:"t"`
	Pedal   *float64 `json:"pedal"`
	Brake   *float64 `json:"brake"`
	Seq     *float64 `json:"seq"`
	Attack  *float64 `json:"attack"`
	Trainer *struct {
		Power   *float64 `json:"power"`
		Cadence *float64 `json:"cadence"`
		Est     *float64 `json:"est"`
	} `json:"trainer"`
	Ts             *float64        `json:"ts"`
	S              *float64        `json:"s"`
	W              *float64        `json:"w"`
	Wkg            *float64        `json:"wkg"`
	Level          PackLevel       `json:"level"`
	Appearance     json.RawMessage `json:"appearance"`
	BikeAppearance json.RawMessage `json:"bikeAppearance"`
	// A race: start (over Distance m; TT: a time trial), join or leave.
	Action   string   `json:"action"`
	Distance *float64 `json:"distance"`
	TT       *bool    `json:"tt"`
	// Keep together: on or off.
	On *bool `json:"on"`
	// A group workout: the workout started, or the seconds to seek to.
	Workout json.RawMessage `json:"workout"`
	Elapsed *float64        `json:"elapsed"`
	// A ride on: to whom.
	To string `json:"to"`
}

func finite(p *float64) bool { return p != nil && !math.IsNaN(*p) && !math.IsInf(*p, 0) }

func clamp01(p *float64) float64 {
	if !finite(p) {
		return 0
	}
	return math.Max(0, math.Min(1, *p))
}

// Handle applies one message from the person with id.
func (r *Room) Handle(id string, raw []byte) { r.HandleFrom(id, nil, raw) }

// HandleFrom applies a message from a connection (nil: any): one another connection has taken its
// rider over from (the same seat) isn't theirs any more.
func (r *Room) HandleFrom(id string, conn Conn, raw []byte) {
	var m inbound
	if json.Unmarshal(raw, &m) != nil {
		return
	}
	r.mu.Lock()
	defer r.mu.Unlock()
	_, x := r.find(id)
	if x == nil || x.conn == nil || x.heldUntil != 0 || (conn != nil && x.conn != conn) {
		return
	}
	now := r.now()
	if chatterKinds[m.T] && !x.chatter(now) {
		return
	}
	switch m.T {
	case "input":
		x.Pedal, x.Brake = clamp01(m.Pedal), clamp01(m.Brake)
		x.Attack = m.Attack != nil && *m.Attack == 1
		x.InputAt = now
		x.TrainerPower, x.ReportedPower, x.Cadence = nil, nil, nil
		x.Estimated = m.Trainer != nil && m.Trainer.Est != nil && *m.Trainer.Est == 1
		if m.Trainer != nil {
			p := 0.0
			if finite(m.Trainer.Power) {
				reported := math.Max(0, math.Min(reportedMaxW, *m.Trainer.Power))
				p = math.Min(2500, reported)
				x.ReportedPower = &reported
			}
			x.TrainerPower = &p
			if finite(m.Trainer.Cadence) {
				c := math.Max(0, math.Min(220, *m.Trainer.Cadence))
				x.Cadence = &c
			}
		}
	case "pacer":
		wkg, current := PacerWkg(m.Wkg), -1.0
		if _, p := r.find("pacer-" + x.ID); p != nil {
			current = p.pacer.wkg
		}
		if wkg != current {
			r.setPacer(x, wkg)
		}
	case "ping":
		ts := 0.0
		if m.Ts != nil {
			ts = *m.Ts
		}
		x.conn.Send(encode(map[string]any{"t": "pong", "ts": ts, "serverTs": now}))
	case "teleport":
		// A development tool (the profiler's jumps): never in a race, and only on a development server.
		if !r.DevTools || r.racing(x.ID) {
			break
		}
		length := r.env.Length
		if !(length > 0) {
			length = 1
		}
		s := math.NaN()
		if m.S != nil {
			s = *m.S
		}
		x.S, x.V = RouteStation(s, length, r.closed()), 0
		movedOnSegments(x)
		if !r.closed() {
			x.Lap = 0
		}
	case "wattOverride":
		if !r.DevTools {
			break
		}
		x.InputAt = now
		if !finite(m.W) || *m.W <= 0 {
			x.WattOverride = nil
		} else {
			w := math.Min(2000, *m.W)
			x.WattOverride = &w
		}
	case "celebrate":
		x.CelebrationUntil = now + celebrateMs
	case "rideOn":
		// To another person here (not a bot, not yourself), once a pair every rideOnGapMs: they are
		// told who it is from, the giver that it went.
		_, to := r.find(m.To)
		if to == nil || to.conn == nil || to == x {
			return
		}
		if x.rideOnsGiven == nil {
			x.rideOnsGiven = map[string]int64{}
		}
		if last, ok := x.rideOnsGiven[to.ID]; ok && now-last < rideOnGapMs {
			return
		}
		x.rideOnsGiven[to.ID] = now
		to.conn.Send(encode(map[string]any{"t": "rideOn", "from": x.ID, "name": x.Name}))
		x.conn.Send(encode(map[string]any{"t": "rideOn", "to": to.ID, "name": to.Name}))
	case "group":
		r.groupMessage(x, m)
	case "together":
		if !r.private || m.On == nil || *m.On == r.together {
			return
		}
		r.together = *m.On
		r.broadcast(encode(map[string]any{"t": "together", "on": r.together}))
	case "ftp":
		// A "match" pack follows its host's FTP.
		ftp := RiderFtp(m.W)
		if ftp == x.FTP {
			return
		}
		x.FTP = ftp
		for _, h := range r.riders {
			if h.conn != nil {
				if h == x && x.packWish == PackMatch {
					r.settlePack(nil)
				}
				break
			}
		}
	case "pack":
		if !ValidPackLevel(m.Level) || m.Level == x.packWish {
			return
		}
		x.packWish = m.Level
		r.settlePack(x)
	case "appearance":
		// The game server has already normalized the look against the rider's current one.
		if look := boundedJSON(m.Appearance); look != nil && !bytes.Equal(look, x.Appearance) {
			x.Appearance = look
			r.broadcast(encode(map[string]any{"t": "appearance", "id": x.ID, "appearance": look}))
		}
	case "bikeAppearance":
		if look := boundedJSON(m.BikeAppearance); look != nil && !bytes.Equal(look, x.BikeLook) {
			x.BikeLook = look
			r.broadcast(encode(map[string]any{"t": "bikeAppearance", "id": x.ID, "bikeAppearance": look}))
		}
	case "race":
		r.raceMessage(x, m)
	}
}

// ---- Simulation

// Step runs one tick and sends its snapshot (tests; the service's loop uses Start).
func (r *Room) Step() {
	r.mu.Lock()
	defer r.mu.Unlock()
	r.simulate()
	r.sendSnapshot()
}

func (r *Room) simulate() {
	r.tick++
	now := r.now()
	// A held racer not back in time leaves.
	for _, x := range append([]*Rider(nil), r.riders...) {
		if x.heldUntil != 0 && now >= x.heldUntil {
			r.leave(x.ID, nil, true)
		}
	}
	r.eventRace(now)
	r.raceStart(now)
	r.groupEnd(now)
	// Drafts first, so each rider's aero this tick already counts the wheel they sit on.
	r.computeDrafts()
	r.computeSitIns()
	r.computeTows()
	r.drivePack()
	for _, x := range r.riders {
		r.integrate(x)
	}
	r.raceProgress(now)
	r.segmentProgress(now)
	// A bot that reaches the end of a point-to-point route leaves the ride.
	if !r.closed() {
		kept := r.riders[:0]
		var gone []string
		for _, x := range r.riders {
			if (x.pack != nil || x.pacer != nil) && x.S >= r.env.Length {
				gone = append(gone, x.ID)
				continue
			}
			kept = append(kept, x)
		}
		r.riders = kept
		for _, id := range gone {
			r.broadcast(encode(map[string]any{"t": "leave", "id": id}))
			r.dropRunner(id, false)
		}
	}
}

// Snapshots, as each person is sent them (protocol.ts SNAP_NEAR_M): the riders within SnapNearM
// along the road (at most the SnapNearMax nearest) every tick, the receiver always, and everyone
// every SnapFullEvery ticks; positions and speeds to the centimetre.
const (
	SnapNearM     = 300.0
	SnapNearMax   = 32
	SnapFullEvery = 10
)

// sendSnapshot sends each person their snapshot: everyone on a full tick, else the riders near
// them. Each rider's entry is written once a tick into one buffer; a person's snapshot is one
// allocation, and a pick of the whole room is the full snapshot, shared.
func (r *Room) sendSnapshot() {
	if r.humans() == 0 {
		return
	}
	now := r.now()
	n := len(r.riders)
	sc := &r.snapScratch
	// JSON for v1 clients, binary for v2 (each written only when someone takes it).
	jsonWanted, binWanted := false, false
	for _, x := range r.riders {
		if x.conn != nil {
			if x.binary {
				binWanted = true
			} else {
				jsonWanted = true
			}
		}
	}
	sc.buf, sc.ends, sc.bin = sc.buf[:0], sc.ends[:0], sc.bin[:0]
	for _, x := range r.riders {
		if jsonWanted {
			sc.buf = appendSnapRider(sc.buf, x, now)
			sc.ends = append(sc.ends, len(sc.buf))
		}
		if binWanted {
			sc.bin = appendSnapRiderBinary(sc.bin, x, now)
		}
	}
	head := `{"t":"snap","tick":` + strconv.FormatInt(r.tick, 10) + `,"ts":` + strconv.FormatInt(now, 10) + `,"riders":[`
	entry := func(i int) []byte {
		from := 0
		if i > 0 {
			from = sc.ends[i-1]
		}
		return sc.buf[from:sc.ends[i]]
	}
	// One person's snapshot: pick nil is the whole room.
	var wholeJSON, wholeBin []byte
	payload := func(binary bool, pick []bool, count int) []byte {
		if binary {
			if pick == nil && wholeBin != nil {
				return wholeBin
			}
			out := appendSnapHead(make([]byte, 0, snapHeadBytes+count*snapEntryBytes), r.tick, now, count)
			for i := 0; i < n; i++ {
				if pick == nil || pick[i] {
					out = append(out, sc.bin[i*snapEntryBytes:(i+1)*snapEntryBytes]...)
				}
			}
			if pick == nil {
				wholeBin = out
			}
			return out
		}
		if pick == nil && wholeJSON != nil {
			return wholeJSON
		}
		size := len(head) + 2 + count
		for i := 0; i < n; i++ {
			if pick == nil || pick[i] {
				size += len(entry(i))
			}
		}
		out := make([]byte, 0, size)
		out = append(out, head...)
		first := true
		for i := 0; i < n; i++ {
			if pick != nil && !pick[i] {
				continue
			}
			if !first {
				out = append(out, ',')
			}
			first = false
			out = append(out, entry(i)...)
		}
		out = append(out, "]}"...)
		if pick == nil {
			wholeJSON = out
		}
		return out
	}
	if !r.sentFull || r.tick-r.fullSnapTick >= SnapFullEvery {
		r.sentFull, r.fullSnapTick = true, r.tick
		for _, x := range r.riders {
			x.wholeRoomDue = false
			if x.conn != nil {
				x.conn.Send(payload(x.binary, nil, n))
			}
		}
		return
	}
	length, closed := r.env.Length, r.closed()
	if cap(sc.picked) < n {
		sc.picked = make([]bool, n)
	}
	picked := sc.picked[:n]
	for _, x := range r.riders {
		if x.conn == nil {
			continue
		}
		// A newcomer sees everyone at once (else far riders would wait at the start for the next whole one).
		if x.wholeRoomDue {
			x.wholeRoomDue = false
			x.conn.Send(payload(x.binary, nil, n))
			continue
		}
		// Within reach along the road (the receiver at distance -1: always in), nearest first when
		// there are too many, then in the room's order.
		sc.near = sc.near[:0]
		for i, y := range r.riders {
			d := -1.0
			if y != x {
				d = math.Abs(routeDelta(y.S, x.S, length, closed))
			}
			if d <= SnapNearM {
				sc.near = append(sc.near, snapNear{i, d})
			}
		}
		if len(sc.near) == n && n <= SnapNearMax+1 {
			x.conn.Send(payload(x.binary, nil, n))
			continue
		}
		if len(sc.near) > SnapNearMax+1 {
			slices.SortFunc(sc.near, func(a, b snapNear) int {
				if a.d != b.d {
					return cmp.Compare(a.d, b.d)
				}
				return a.i - b.i
			})
			sc.near = sc.near[:SnapNearMax+1]
		}
		for i := range picked {
			picked[i] = false
		}
		for _, e := range sc.near {
			picked[e.i] = true
		}
		x.conn.Send(payload(x.binary, picked, len(sc.near)))
	}
}

// Binary snapshots (snapshotCodec.ts): a frame is type 1, the tick (u32), ts (f64, Unix ms) and
// the count (u16), then an 18-byte entry a rider, little-endian.
const (
	snapHeadBytes  = 15
	snapEntryBytes = 18
	snapNoCadence  = 255
)

func appendSnapHead(b []byte, tick, ts int64, count int) []byte {
	b = append(b, 1)
	b = binary.LittleEndian.AppendUint32(b, uint32(tick))
	b = binary.LittleEndian.AppendUint64(b, math.Float64bits(float64(ts)))
	return binary.LittleEndian.AppendUint16(b, uint16(count))
}

// appendSnapRiderBinary writes a rider's entry as the TypeScript room does: the JSON entry's
// rounded numbers (centimetres, whole watts), then rounded again into the format's units.
func appendSnapRiderBinary(b []byte, x *Rider, now int64) []byte {
	u16 := func(v float64) uint16 { return uint16(math.Max(0, math.Min(65535, jsRound(v)))) }
	s := jsRound(x.S*100) / 100
	v := jsRound(x.V*100) / 100
	tow := jsRound(x.Tow*10) / 10
	b = binary.LittleEndian.AppendUint16(b, uint16(x.Slot))
	b = binary.LittleEndian.AppendUint32(b, uint32(math.Max(0, math.Min(4294967295, jsRound(s*100)))))
	b = binary.LittleEndian.AppendUint16(b, u16(v*100))
	b = binary.LittleEndian.AppendUint16(b, u16(jsRound(x.Power)))
	b = binary.LittleEndian.AppendUint16(b, u16(float64(x.Lap)))
	b = binary.LittleEndian.AppendUint16(b, u16(jsRound(x.Draft)))
	cadence := byte(snapNoCadence)
	if x.TrainerPower != nil && x.Cadence != nil {
		c := *x.Cadence
		if now-x.InputAt > staleInputMs {
			c = 0
		}
		cadence = byte(math.Max(0, math.Min(254, jsRound(c))))
	}
	flags := byte(0)
	if x.CelebrationUntil > now {
		flags = 1
	}
	b = append(b, cadence, flags)
	return binary.LittleEndian.AppendUint16(b, uint16(int16(math.Max(-32768, math.Min(32767, jsRound(tow*10))))))
}

type snapNear struct {
	i int
	d float64
}

// snapScratch: a room's buffers for writing its snapshots, kept from tick to tick.
type snapScratch struct {
	buf    []byte
	bin    []byte
	ends   []int
	near   []snapNear
	picked []bool
}

// appendSnapRider writes a rider's snapshot entry as the TypeScript room's JSON.stringify does.
func appendSnapRider(b []byte, x *Rider, now int64) []byte {
	b = append(b, `{"id":`...)
	b = appendJSONString(b, x.ID)
	b = append(b, `,"s":`...)
	b = appendJSNumber(b, jsRound(x.S*100)/100)
	b = append(b, `,"v":`...)
	b = appendJSNumber(b, jsRound(x.V*100)/100)
	b = append(b, `,"lap":`...)
	b = strconv.AppendInt(b, int64(x.Lap), 10)
	b = append(b, `,"power":`...)
	b = appendJSNumber(b, jsRound(x.Power))
	if x.TrainerPower != nil && x.Cadence != nil {
		c := *x.Cadence
		if now-x.InputAt > staleInputMs {
			c = 0
		}
		b = append(b, `,"cadence":`...)
		// Whole rpm, as a binary snapshot carries it.
		b = appendJSNumber(b, jsRound(c))
	}
	b = append(b, `,"draft":`...)
	b = appendJSNumber(b, jsRound(x.Draft))
	if tow := jsRound(x.Tow*10) / 10; tow != 0 {
		b = append(b, `,"tow":`...)
		b = appendJSNumber(b, tow)
	}
	if x.CelebrationUntil > now {
		b = append(b, `,"celebrating":true`...)
	}
	return append(b, '}')
}

// appendJSNumber writes v as JavaScript's JSON.stringify does: the shortest digits that read back
// as v, an exponent only below 1e-6 or from 1e21, and -0 as 0.
func appendJSNumber(b []byte, v float64) []byte {
	if v == 0 {
		return append(b, '0')
	}
	if a := math.Abs(v); a < 1e-6 || a >= 1e21 {
		e := strconv.AppendFloat(nil, v, 'e', -1, 64)
		// Go writes e-07 and e+21; JavaScript e-7 and e+21.
		if k := bytes.IndexByte(e, 'e'); k >= 0 && k+3 < len(e) && e[k+2] == '0' {
			e = append(e[:k+2], e[k+3:]...)
		}
		return append(b, e...)
	}
	return strconv.AppendFloat(b, v, 'f', -1, 64)
}

// appendJSONString writes s quoted; ids are plain (letters, digits, - and _), anything else goes
// through encoding/json.
func appendJSONString(b []byte, s string) []byte {
	for i := 0; i < len(s); i++ {
		if c := s[i]; c < 0x20 || c == '"' || c == '\\' || c >= 0x7f || c == '<' || c == '>' || c == '&' {
			q, _ := json.Marshal(s)
			return append(b, q...)
		}
	}
	b = append(b, '"')
	b = append(b, s...)
	return append(b, '"')
}

// drivePack: bots choose power from the road and the riders around them.
func (r *Room) drivePack() {
	now := r.now()
	t := float64(now-r.startedAt) / 1000
	length, closed := r.env.Length, r.closed()
	gap := func(from, to float64) float64 {
		d := to - from
		if closed {
			d = math.Mod(math.Mod(d, length)+length, length)
		}
		return d
	}
	// withBunch: a person with this bot's group: each rider from them up to it within a draft's
	// reach of the next. Their own draft read so, a bot on their wheel (its leader's bonus) made the
	// bunch stop waiting: on long routes it drifted kilometres apart and never regrouped.
	withBunch := func(h, b *Rider) bool {
		span, xs := gap(h.S, b.S), make([]float64, 0, len(r.riders))
		for _, o := range r.riders {
			if x := gap(h.S, o.S); x > 0 && x <= span {
				xs = append(xs, x)
			}
		}
		slices.Sort(xs)
		at := 0.0
		for _, x := range xs {
			if x-at > bikeLenM+draftEndM {
				return false
			}
			at = x
		}
		return true
	}
	// The bunch's pace: the pack's average W/kg at its strength.
	paceWkg, bots := 0.0, 0
	for _, b := range r.riders {
		if b.pack != nil {
			paceWkg += b.pack.rider.FTP / b.WeightKg
			bots++
		}
	}
	if bots > 0 {
		paceWkg /= float64(bots)
	} else {
		paceWkg = 0
	}
	// The first racing bot's metres to the line: one far behind it chases (ChaseM).
	lead := math.Inf(1)
	for _, b := range r.riders {
		if b.pack != nil && r.racingBot(b.ID) {
			lead = math.Min(lead, r.toLine(b))
		}
	}
	for _, b := range r.riders {
		// A pace partner holds its W/kg exactly: its own weight, whatever the road or the group.
		if b.pacer != nil {
			w := b.pacer.wkg * b.WeightKg
			b.WattOverride, b.InputAt = &w, now
			continue
		}
		if b.pack == nil {
			continue
		}
		// The wheel: the nearest rider ahead within 40 m that is riding (one stopped is ridden round).
		racing := r.racingBot(b.ID)
		wheel, wheelSpeed, human, humanDrafts, humanV, ridingNear := -1.0, 0.0, -1.0, false, 0.0, false
		for _, o := range r.riders {
			if o == b {
				continue
			}
			ahead, behind := gap(b.S, o.S), gap(o.S, b.S)
			if ahead > .5 && ahead <= 40 && o.V >= wheelMinMps && (wheel < 0 || ahead < wheel) {
				wheel, wheelSpeed = ahead, o.V
			}
			// Bots in a race race: they don't ease off for the people behind.
			if o.conn != nil && !racing && behind > .5 && behind <= WaitM && (human < 0 || behind < human) {
				human, humanDrafts, humanV = behind, withBunch(o, b), o.V
			}
			if o.conn != nil && o.V >= StoppedMps && (ahead <= WaitM || behind <= WaitM) {
				ridingNear = true
			}
		}
		humanStopped := human >= 0 && humanV < StoppedMps && !ridingNear
		grade, headwind, mass, v, draft, cdA, crr := r.gradeAt(b.S), r.headwindAt(b.S), SystemMass(b.WeightKg), b.V, b.Draft, RiderCdA(b.WeightKg), r.crrAt(b.S)
		hold := func(speed float64) float64 {
			return HoldPower(v, speed, grade, mass, cdA, headwind, draft, crr)
		}
		sit := PackSituation{Grade: grade, Speed: b.V, Time: t, WheelAhead: wheel, WheelSpeed: wheelSpeed,
			HumanBehind: human, HumanDrafts: humanDrafts, HumanStopped: humanStopped, PaceWkg: paceWkg, Hold: hold, Racing: racing}
		// A racing bot knows how far its line is (its kick), and whether the race is a time trial.
		if racing {
			sit.ToLine, sit.TT = r.toLine(b), r.race.tt
			sit.Chase = !sit.TT && sit.ToLine > lead+ChaseM
		}
		w := PackPower(b.pack.rider, &b.pack.state, sit, TickDT)
		b.WattOverride = &w
		b.InputAt = now
		// Waiting for a person who hasn't set off: the bunch pulls up, and rolls when they do.
		b.Brake = 0
		if humanStopped && human > 4 && !humanDrafts && b.V > .5 {
			b.Brake = WaitBrake
		}
	}
}

// Pack riders ride round a rider slower than this (m/s), not on its wheel.
const wheelMinMps = 3.0

// computeSitIns: a keyboard rider closing on a wheel eases the pedal to hold it SitGapM behind, as a
// rider on a trainer does by feel, instead of riding into it and out of the draft. Never harder than
// the rider pedals; an attack rides past.
func (r *Room) computeSitIns() {
	length, closed := r.env.Length, r.closed()
	for _, x := range r.riders {
		x.sit = x.Pedal
		if x.conn == nil || x.Attack || x.Pedal <= 0 || x.TrainerPower != nil || x.WattOverride != nil {
			continue
		}
		var wheel *Rider
		wheelGap := math.Inf(1)
		for _, o := range r.riders {
			if o == x {
				continue
			}
			d := o.S - x.S
			if closed {
				d = math.Mod(math.Mod(d, length)+length, length)
			}
			if d > .5 && d <= bikeLenM+draftEndM && d < wheelGap {
				wheel, wheelGap = o, d
			}
		}
		if wheel == nil {
			continue
		}
		want := SitInSpeed(wheelGap, wheel.V)
		if x.V <= want {
			continue
		}
		power := HoldPower(x.V, want, r.gradeAt(x.S), SystemMass(KeyboardRiderKg), RiderCdA(KeyboardRiderKg), r.headwindAt(x.S), x.Draft, r.crrAt(x.S))
		x.sit = math.Min(x.Pedal, power/KeyboardThresholdW)
	}
}

// Drafting (src/server/room.ts, line for line): one wheel ahead cuts ~38% of the air, full to a
// 0.5 m wheel gap and fading out by 6 m; a line ahead cuts more (2nd, 3rd, 4th wheel ≈ 38%, 46%,
// 49%); someone on a rider's wheel gives it ~2%. Gaps are wheel to wheel: the route gap less a bike
// length (closer is alongside, and the draft comes from the wheel beyond).
const (
	bikeLenM   = 1.7
	draftFullM = 0.5
	draftEndM  = 6.0
	draftOne   = 0.38
	draftCap   = 0.5
	draftLead  = DraftMaxShare - draftCap
	draftLeadM = 1.0
)

var draftLine = [3]float64{1, 1.2, 1.3}

type wheelAhead struct {
	rider *Rider
	gap   float64
}

// computeDrafts: each rider's wheel ahead (the nearest a bike length to a bike length + 6 m ahead;
// ties to the lower id), then the saving from its gap, the wheels in line ahead (up to three) and
// whether someone sits on the rider's own wheel, as watts saved this tick.
func (r *Room) computeDrafts() {
	length := r.env.Length
	ahead := map[*Rider]wheelAhead{}
	onWheel := map[*Rider]float64{}
	// While a race runs, its riders still racing (people and the pack) draft only off each other, and
	// the rest of the room off each other: no one outside it pulls a racer along or sits on a racer's
	// wheel to lend the lead's saving. A time trial's racers draft off no one, as a pace partner.
	racing := map[string]bool{}
	if r.race != nil && r.race.phase == "racing" {
		for _, e := range r.race.entrants {
			if e.FinishMs == nil {
				racing[e.ID] = true
			}
		}
	}
	alone := func(x *Rider) bool { return x.pacer != nil || (r.race != nil && r.race.tt && racing[x.ID]) }
	for _, x := range r.riders {
		// A pace partner takes no draft and gives none: its speed is its W/kg's alone, so a group can't
		// drag it faster, and staying with it is riding that W/kg (in a race, on a segment, anywhere).
		if alone(x) {
			continue
		}
		var best *Rider
		bestGap := math.Inf(1)
		for _, o := range r.riders {
			if o == x || alone(o) || racing[o.ID] != racing[x.ID] {
				continue
			}
			gap := o.S - x.S
			if gap < 0 {
				if !r.closed() {
					continue
				}
				gap += length
			}
			if gap < bikeLenM || gap > bikeLenM+draftEndM {
				continue
			}
			if gap < bestGap || (gap == bestGap && best != nil && o.ID < best.ID) {
				best, bestGap = o, gap
			}
		}
		if best == nil {
			continue
		}
		ahead[x] = wheelAhead{best, bestGap}
		w := bestGap - bikeLenM
		if old, ok := onWheel[best]; !ok || w < old {
			onWheel[best] = w
		}
	}
	for _, x := range r.riders {
		if alone(x) {
			x.Draft = 0
			continue
		}
		cut := 0.0
		if a, ok := ahead[x]; ok {
			w := a.gap - bikeLenM
			one := draftOne
			if w > draftFullM {
				one = draftOne * (draftEndM - w) / (draftEndM - draftFullM)
			}
			wheels := 1
			if a2, ok := ahead[a.rider]; ok {
				wheels++
				if _, ok := ahead[a2.rider]; ok {
					wheels++
				}
			}
			cut = math.Min(draftCap, one*draftLine[wheels-1])
		}
		if w, ok := onWheel[x]; ok && w <= draftLeadM {
			cut += draftLead
		}
		if cut == 0 {
			x.Draft = 0
			continue
		}
		v := math.Max(x.V, .5)
		full := math.Max(0, AerodynamicForce(v, r.headwindAt(x.S), RiderCdA(r.rideWeight(x))))
		x.Draft = cut * full * v
	}
}

// groupWorkout is a private room's group workout: everyone rides the host's workout on the room's
// clock, seconds in = ((PausedAt or now) - StartAt) / 1000; each rider's watts are their own FTP's.
type groupWorkout struct {
	ID       int64           `json:"id"`
	Workout  json.RawMessage `json:"workout"`
	Host     string          `json:"host"`
	StartAt  int64           `json:"startAt"`
	PausedAt *int64          `json:"pausedAt"`
}

// The largest workout a room relays (its JSON), and the most steps; a group workout ends this long
// after its last second (every rider's own clock has marked it done by then).
const (
	groupEndGraceS       = 10
	groupWorkoutMaxBytes = 32768
	groupWorkoutMaxSteps = 400
)

// groupMessage: anyone in a private room starts a group workout (and hosts it), which keeps the group
// together too; only its host pauses, resumes, seeks or stops it.
func (r *Room) groupMessage(x *Rider, m inbound) {
	if !r.private {
		return
	}
	now := r.now()
	if m.Action == "start" {
		// One at a time: while a group workout runs only its host starts another (no taking it over).
		if r.group != nil && r.group.Host != x.ID {
			return
		}
		var w struct {
			Steps []json.RawMessage `json:"steps"`
		}
		if len(m.Workout) == 0 || m.Workout[0] != '{' || len(m.Workout) > groupWorkoutMaxBytes || json.Unmarshal(m.Workout, &w) != nil || len(w.Steps) == 0 || len(w.Steps) > groupWorkoutMaxSteps {
			return
		}
		// Its length: the steps a rider's app rides (1 s to 4 h each); none, no workout.
		length := 0.0
		for _, raw := range w.Steps {
			// Numbers kept as written: one out of a float's range elsewhere in the step doesn't drop
			// its duration (as JavaScript reads it: Infinity).
			dec := json.NewDecoder(bytes.NewReader(raw))
			dec.UseNumber()
			var st map[string]any
			if dec.Decode(&st) != nil {
				continue
			}
			if n, ok := st["duration"].(json.Number); ok {
				if d, err := n.Float64(); err == nil && d >= 1 && d <= 14400 {
					length += d
				}
			}
		}
		if length == 0 {
			return
		}
		r.groupSeq++
		r.groupLengthS = length
		r.group = &groupWorkout{ID: r.groupSeq, Workout: append(json.RawMessage(nil), m.Workout...), Host: x.ID, StartAt: now}
		if !r.together {
			r.together = true
			r.broadcast(encode(map[string]any{"t": "together", "on": true}))
		}
	} else {
		g := r.group
		if g == nil || g.Host != x.ID {
			return
		}
		switch m.Action {
		case "stop":
			r.group = nil
		case "pause":
			if g.PausedAt != nil {
				return
			}
			p := now
			g.PausedAt = &p
		case "resume":
			if g.PausedAt == nil {
				return
			}
			g.StartAt += now - *g.PausedAt
			g.PausedAt = nil
		case "seek":
			if !finite(m.Elapsed) {
				return
			}
			at := now
			if g.PausedAt != nil {
				at = *g.PausedAt
			}
			g.StartAt = at - int64(jsRound(math.Max(0, math.Min(86400, *m.Elapsed))*1000))
		default:
			return
		}
	}
	r.broadcast(encode(map[string]any{"t": "group", "group": r.group}))
}

// groupEnd: a group workout ridden past its end (and the grace) is over: the room says so, and
// anyone may start the next.
func (r *Room) groupEnd(now int64) {
	g := r.group
	if g == nil || g.PausedAt != nil || float64(now-g.StartAt) < (r.groupLengthS+groupEndGraceS)*1000 {
		return
	}
	r.group = nil
	r.broadcast(encode(map[string]any{"t": "group", "group": nil}))
}

// Keep together: riders ride free within togetherFreeM of the group's middle (m); past it, a spring
// (N/m) and a damper on the speed apart (N per m/s) pull them back, never more than togetherMaxN.
const (
	togetherFreeM  = 3.0
	togetherSpring = 4.0
	togetherDamp   = 30.0
	togetherMaxN   = 40.0
)

// computeTows: keep together (a private room's choice, not while racing). A person more than
// togetherFreeM from the group's middle is towed toward it; inside it everyone rides free and drafts
// as ever. On a loop, distances go the short way round. The group is the people riding: one held
// (paused, loading, their ride ended: brakes full on), gone quiet (no input) or finished on a
// point-to-point route is neither pulled along nor holds the others back.
func (r *Room) computeTows() {
	var people []*Rider
	now, closed, length := r.now(), r.closed(), r.env.Length
	for _, x := range r.riders {
		x.inGroup = x.conn != nil && x.Brake < 1 && now-x.InputAt <= staleInputMs && (closed || x.S < length)
		if x.inGroup {
			people = append(people, x)
		}
	}
	if !r.together || len(people) < 2 || (r.race != nil && r.race.phase == "racing") {
		for _, x := range r.riders {
			x.Tow = 0
		}
		return
	}
	ref := people[0]
	off := func(x *Rider) float64 {
		d := x.S - ref.S
		if closed {
			d = math.Mod(math.Mod(d, length)+length, length)
			if d > length/2 {
				d -= length
			}
		}
		return d
	}
	mean, speed := 0.0, 0.0
	for _, x := range people {
		mean += off(x)
		speed += x.V
	}
	mean /= float64(len(people))
	speed /= float64(len(people))
	for _, x := range r.riders {
		if !x.inGroup {
			x.Tow = 0
			continue
		}
		gap, past := off(x)-mean, 0.0
		if gap > togetherFreeM {
			past = gap - togetherFreeM
		} else if gap < -togetherFreeM {
			past = gap + togetherFreeM
		}
		if past == 0 {
			x.Tow = 0
			continue
		}
		x.Tow = math.Max(-togetherMaxN, math.Min(togetherMaxN, -togetherSpring*past-togetherDamp*(x.V-speed)))
	}
}

// rideWeight is the weight a rider moves as: the keyboard rider's on the keyboard, else their own.
func (r *Room) rideWeight(x *Rider) float64 {
	if r.now()-x.InputAt <= staleInputMs && x.TrainerPower == nil && x.WattOverride == nil && !r.rollsInRace(x) {
		return KeyboardRiderKg
	}
	return r.bodyWeight(x)
}

// bodyWeight is a person's own weight, or their race weight (raceRunner.Kg) while in a race they
// haven't finished.
func (r *Room) bodyWeight(x *Rider) float64 {
	if r.race != nil && r.race.phase != "done" {
		if i := r.runnerAt(x.ID); i >= 0 {
			if e := r.race.entrants[i]; e.Kg > 0 && e.FinishMs == nil {
				return e.Kg
			}
		}
	}
	return x.WeightKg
}

func (r *Room) integrate(x *Rider) {
	length := r.env.Length
	if !r.closed() && x.S >= length {
		x.V, x.Power, x.Lap = 0, 0, 1
		return
	}
	kPower, kReserve := KeyboardAttack(x.sit, x.Attack, KeyboardThresholdW, x.Reserve, TickDT)
	stale := r.now()-x.InputAt > staleInputMs
	keyboard := !stale && x.TrainerPower == nil && x.WattOverride == nil
	rolling := keyboard && r.rollsInRace(x)
	if rolling {
		keyboard = false
	}
	if keyboard {
		x.Reserve = kReserve
	} else {
		_, x.Reserve = KeyboardAttack(0, false, 1, x.Reserve, TickDT)
	}
	power := kPower
	switch {
	case stale, rolling:
		power = 0
	case x.TrainerPower != nil:
		power = *x.TrainerPower
	case x.WattOverride != nil:
		power = *x.WattOverride
	}
	x.Power = power
	v := math.Max(x.V, .5)
	weight := r.bodyWeight(x)
	if keyboard {
		weight = KeyboardRiderKg
	}
	mass := SystemMass(weight)
	resistance := RoadLoadForce(x.V, r.gradeAt(x.S), mass, RiderCdA(weight), r.headwindAt(x.S), x.Draft, r.crrAt(x.S))
	fNet := power*DrivetrainEfficiency/v - resistance - x.Brake*350 + x.Tow
	nv := x.V + (fNet/mass)*TickDT
	nv = math.Max(minSpeed, math.Min(maxSpeed, nv))
	x.V = nv
	x.S += x.V * TickDT
	// Metres on measured power (route badges and their XP): a trainer or power meter, not a basic
	// trainer's wheel-speed estimate. Kept together, the group's pull forward helps the back of it
	// along: those metres count while the rider's own legs push half what the road takes or as hard
	// as the group pulls, not while the group carries them (a dropped-out 0 W). (Half the road alone:
	// into every climb the speed carried pays the rest, and both riders of a 240 W + 150 W pair lost
	// the badge; the pull alone: a rider pulled back up to speed after a 15 s pause lost theirs.)
	if !stale && x.ReportedPower != nil && !x.Estimated && (x.Tow <= 0 || power*DrivetrainEfficiency/v >= math.Min(x.Tow, .5*resistance)) {
		x.measuredM += x.V * TickDT
	}
	if !r.closed() {
		if x.S >= length {
			x.S, x.V, x.Lap = length, 0, 1
			r.lineCrossed(x)
		}
		return
	}
	for x.S >= length {
		x.S -= length
		x.Lap++
		r.lineCrossed(x)
	}
}

func (r *Room) sample(values []float64, s float64) float64 {
	n := len(values)
	if n == 0 {
		return 0
	}
	u := RouteStation(s, r.env.Length, r.closed()) / r.env.Length
	span := float64(n)
	if !r.closed() {
		span = float64(n - 1)
	}
	return values[int(math.Min(float64(n-1), math.Floor(u*span)))]
}

func (r *Room) gradeAt(s float64) float64    { return r.sample(r.env.Grades, s) }
func (r *Room) headwindAt(s float64) float64 { return r.sample(r.env.Headwinds, s) }

// crrAt is the surface's rolling resistance at s: tarmac's unless the route says otherwise.
func (r *Room) crrAt(s float64) float64 {
	if len(r.env.Rollings) == 0 {
		return RollingResistance
	}
	return r.sample(r.env.Rollings, s)
}

// chatterKinds: messages that make the room tell everyone (settings, races, group rides): a few a
// second per rider, chatterPerS up to chatterBurst at once, so no one can flood the others'
// connections (room.ts, CHATTER_KINDS).
var chatterKinds = map[string]bool{"pacer": true, "celebrate": true, "group": true, "together": true, "ftp": true, "pack": true, "appearance": true, "bikeAppearance": true, "race": true, "rideOn": true}

const chatterPerS, chatterBurst = 2.0, 6.0

func (x *Rider) chatter(now int64) bool {
	if !x.chatterStarted {
		x.chatterTokens, x.chatterAt, x.chatterStarted = chatterBurst, now, true
	}
	x.chatterTokens = math.Min(chatterBurst, x.chatterTokens+math.Max(0, float64(now-x.chatterAt))/1000*chatterPerS)
	x.chatterAt = now
	if x.chatterTokens < 1 {
		return false
	}
	x.chatterTokens--
	return true
}
