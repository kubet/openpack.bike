package game

import (
	"context"
	"crypto/rand"
	"encoding/json"
	"errors"
	"fmt"
	"log/slog"
	"net/http"
	"regexp"
	"sort"
	"strconv"
	"strings"
	"sync"
	"sync/atomic"
	"time"

	"github.com/coder/websocket"

	"openpack/backend/internal/auth"
)

// EmptyRoomAfter: a room nobody has ridden in this long stops ticking and frees its route.
const EmptyRoomAfter = 60 * time.Second

// EnvLoader fetches a route's room data from the game server, which builds routes.
type EnvLoader func(ctx context.Context, mapName string) (Env, error)

// SessionUser resolves a signed-in rider's session token to their account id and name.
type SessionUser func(ctx context.Context, token string) (id, name string, ok bool)

// Hub holds a room per route, created on the first join and retired when empty.
type Hub struct {
	// DevTools: rooms accept development tools, route jumps and power set by hand (OPENPACK_DEV=1).
	DevTools bool
	// The scheduled races its rooms called (once each, whatever room).
	calledRaces calledRaces
	// Efforts: where the rooms send signed-in riders' timed segments (the boards).
	Efforts func(SegmentEffort)
	// Routes: where the rooms send signed-in riders' catalog routes ridden whole (their badges).
	Routes func(RouteDone)
	// Leaders: a route's segment leaders, for the jerseys its rooms show (jerseys.go); nil: none.
	Leaders Leaders
	// RunnerKey: the runners' key (OPENPACK_RUNNER_KEY): connections holding it are taken from
	// other machines (game servers); without it, only this machine's.
	RunnerKey string
	// Tickets: checks ride tickets (Hello.Ticket) with the secret the API signs them with; nil: the
	// session cookie is looked up instead (SessionUser, RaceWeight, EventFor).
	Tickets *auth.Keyed
	// EventFor: the scheduled ride a private room's code belongs to (store.EventByRoom); nil: none.
	EventFor func(ctx context.Context, roomCode string) (RoomEvent, bool)
	// RaceWeight: a signed-in rider's weight for races (store.RaceWeight); nil: their own.
	RaceWeight func(ctx context.Context, userID string) (kg float64, ok bool)
	// MaxPeople, MaxRoomPeople: the most people this runner takes, in all and in one room (0: no limit).
	MaxPeople, MaxRoomPeople int
	meter                    Meter
	people                   atomic.Int64
	ticketLogAt              atomic.Int64
	load                     EnvLoader
	session                  SessionUser
	packEnabled              bool

	mu       sync.Mutex
	rooms    map[string]*roomEntry
	presence map[string]presence // account id → where they ride
	// Seats' metres toward the line while their riders are away, for every room (room.go).
	badgeSeats badgeSeats
}

type roomEntry struct {
	ready chan struct{}
	room  *Room
	err   error
}

type presence struct {
	Where
	conn string
	// The room's key on this runner (a public route's shard: "map#2").
	key string
}

// maxShards: the most rooms one public route rides in on a runner.
const maxShards = 1000

// shardKey is a public route's nth room: the route's name, then "map#2", "map#3"…
func shardKey(base string, n int) string {
	if n <= 1 {
		return base
	}
	return base + "#" + strconv.Itoa(n)
}

// friendShard is the shard a rider joining `near` (an account) on this route starts in: theirs,
// when they ride its public rooms here; else the first.
func (h *Hub) friendShard(mapName, near string) int {
	if near == "" {
		return 1
	}
	h.mu.Lock()
	p, ok := h.presence[near]
	h.mu.Unlock()
	if !ok || p.Map != mapName || p.Room != "" {
		return 1
	}
	if i := strings.LastIndexByte(p.key, '#'); i >= 0 {
		if n, err := strconv.Atoi(p.key[i+1:]); err == nil {
			return n
		}
	}
	return 1
}

// seatShard is the public room of this route still holding a rider's seat (a racer held through a
// dropped connection, or one whose old connection isn't known gone yet), so a reconnect goes back
// to its race and not to whichever room has a place first; 0 when none does.
func (h *Hub) seatShard(base, seat string) int {
	if seat == "" {
		return 0
	}
	type shard struct {
		n    int
		room *Room
	}
	var shards []shard
	h.mu.Lock()
	for key, e := range h.rooms {
		n := 0
		if key == base {
			n = 1
		} else if rest, ok := strings.CutPrefix(key, base+"#"); ok {
			n, _ = strconv.Atoi(rest)
		}
		if n > 0 && e.room != nil {
			shards = append(shards, shard{n, e.room})
		}
	}
	h.mu.Unlock()
	for _, s := range shards {
		if s.room.holdsSeat(seat) {
			return s.n
		}
	}
	return 0
}

// Where a rider is riding: the route, and the private room when it is one. Private: in a private
// room whose code isn't passed on (Riding).
type Where struct {
	Map     string `json:"map"`
	Room    string `json:"room,omitempty"`
	Private bool   `json:"private,omitempty"`
}

func NewHub(load EnvLoader, session SessionUser, packEnabled bool) *Hub {
	return &Hub{load: load, session: session, packEnabled: packEnabled, rooms: map[string]*roomEntry{}, presence: map[string]presence{}}
}

// room returns the running room for key (the route, or route~code for a private room), loading
// the route's data once however many join at once.
func (h *Hub) room(ctx context.Context, key, mapName string, given *RoomEvent) (*Room, error) {
	name := key
	h.mu.Lock()
	e, ok := h.rooms[name]
	// A crashed room (Room.advance) is left for a new one: its riders come back to that.
	if !ok || e.room != nil && e.room.crashed.Load() {
		e = &roomEntry{ready: make(chan struct{})}
		h.rooms[name] = e
		h.mu.Unlock()
		env, err := h.load(ctx, mapName)
		// A private room may be a scheduled ride's (looked up before the hub is locked again).
		event := given
		if i := strings.IndexByte(key, '~'); i >= 0 && event == nil && h.EventFor != nil && err == nil {
			if ev, ok := h.EventFor(ctx, key[i+1:]); ok && ev.Map == mapName {
				event = &ev
			}
		}
		h.mu.Lock()
		if err != nil {
			e.err = err
			delete(h.rooms, name)
		} else {
			env.Map = mapName
			e.room = NewRoom(env, nil, h.packEnabled)
			e.room.DevTools = h.DevTools
			e.room.Efforts = h.Efforts
			e.room.Routes = h.Routes
			e.room.Leaders = h.Leaders
			e.room.meter = &h.meter
			e.room.badgeSeats = &h.badgeSeats
			e.room.MaxPeople = h.MaxRoomPeople
			e.room.private = strings.Contains(key, "~")
			e.room.key, e.room.called = name, &h.calledRaces
			if event != nil {
				e.room.event = event
				e.room.together = event.Kind == "group" && event.Together
			}
			e.room.Start()
			e.room.watchJerseys()
		}
		close(e.ready)
	}
	h.mu.Unlock()
	select {
	case <-e.ready:
	case <-ctx.Done():
		return nil, ctx.Err()
	}
	if e.room != nil && given != nil {
		e.room.attachEvent(given)
	}
	return e.room, e.err
}

// retireLater stops a room still empty after EmptyRoomAfter.
func (h *Hub) retireLater(name string, room *Room) {
	time.AfterFunc(EmptyRoomAfter, func() {
		h.mu.Lock()
		defer h.mu.Unlock()
		if e, ok := h.rooms[name]; ok && e.room == room && room.Humans() == 0 {
			room.Stop()
			delete(h.rooms, name)
		}
	})
}

// Lobby is a route being ridden right now.
type Lobby struct {
	Map    string `json:"map"`
	Riders int    `json:"riders"`
	Bots   int    `json:"bots"`
}

// Lobbies lists the rooms with people in them, busiest first.
func (h *Hub) Lobbies() []Lobby {
	h.mu.Lock()
	entries := make(map[string]*Room, len(h.rooms))
	for name, e := range h.rooms {
		// Private rooms are for the people with the link: never listed.
		if e.room != nil && !strings.Contains(name, "~") {
			entries[name] = e.room
		}
	}
	h.mu.Unlock()
	// A route's shards are one lobby.
	byMap := map[string]*Lobby{}
	for name, room := range entries {
		people, bots := room.Counts()
		if people == 0 {
			continue
		}
		if i := strings.IndexByte(name, '#'); i >= 0 {
			name = name[:i]
		}
		if l := byMap[name]; l != nil {
			l.Riders += people
			l.Bots += bots
		} else {
			byMap[name] = &Lobby{Map: name, Riders: people, Bots: bots}
		}
	}
	out := []Lobby{}
	for _, l := range byMap {
		out = append(out, *l)
	}
	sort.Slice(out, func(i, j int) bool {
		if out[i].Riders != out[j].Riders {
			return out[i].Riders > out[j].Riders
		}
		return out[i].Map < out[j].Map
	})
	return out
}

// People counts everyone riding in this runner's rooms, private ones too (Lobbies lists only the
// open ones): the "on the road now" total.
func (h *Hub) People() int {
	h.mu.Lock()
	rooms := make([]*Room, 0, len(h.rooms))
	for _, e := range h.rooms {
		if e.room != nil {
			rooms = append(rooms, e.room)
		}
	}
	h.mu.Unlock()
	n := 0
	for _, r := range rooms {
		n += r.Humans()
	}
	return n
}

// Riding reports where each of these accounts is riding now (absent: not riding). A private room's
// code is passed on only while the rider is its one person (their own route, a quick race with its
// pack) or it is a scheduled ride's (listed for all): a room shared with other people is theirs to
// invite to, not their friends' friends.
func (h *Hub) Riding(userIDs []string) map[string]Where {
	out := map[string]Where{}
	// The rooms are asked once the hub is let go (a room's lock waits on its tick).
	asks := map[string]*Room{}
	h.mu.Lock()
	for _, id := range userIDs {
		p, ok := h.presence[id]
		if !ok {
			continue
		}
		out[id] = p.Where
		if p.Room != "" {
			if e := h.rooms[p.key]; e != nil {
				asks[id] = e.room
			} else {
				asks[id] = nil
			}
		}
	}
	h.mu.Unlock()
	for id, room := range asks {
		if room == nil || !room.openToFriends() {
			w := out[id]
			w.Room, w.Private = "", true
			out[id] = w
		}
	}
	return out
}

// ---- The game server's connections (one per rider)

// Hello is a rider's hello as the game server forwards it: its own connection id for the rider,
// the resolved route, and the looks already normalized. Session is the rider's session cookie.
type Hello struct {
	T              string          `json:"t"`
	V              int             `json:"v"`
	ID             string          `json:"id"`
	Name           string          `json:"name"`
	Map            string          `json:"map"`
	At             *At             `json:"at"`
	Pack           PackLevel       `json:"pack"`
	WeightKg       *float64        `json:"weightKg"`
	FTP            *float64        `json:"ftp"`
	PacerWkg       *float64        `json:"pacerWkg"`
	Appearance     json.RawMessage `json:"appearance"`
	BikeAppearance json.RawMessage `json:"bikeAppearance"`
	Session        string          `json:"session"`
	// Ticket: what the API vouches for (auth.RideTicket): who the rider is, their weight for races,
	// the scheduled ride their room is. A runner without a database knows them by it alone.
	Ticket string `json:"ticket"`
	// A private room's code (a link friends share). (The account to start next to comes in the
	// ticket: only a friend's.)
	Room string `json:"room"`
	// Seat: the client's key for this ride (JoinInfo.Seat).
	Seat string `json:"seat"`
}

var (
	idPattern   = regexp.MustCompile(`^[A-Za-z0-9_-]{1,64}$`)
	seatPattern = regexp.MustCompile(`^[A-Za-z0-9_-]{16,64}$`)
	roomPattern = regexp.MustCompile(`^[a-z0-9]{6,16}$`)
	mapPattern  = regexp.MustCompile(`^[a-zA-Z0-9_-]{1,120}$`)
	// A rider's own route (imported or built): private, ridden alone or with the people they invite.
	customRoute = regexp.MustCompile(`^route_[a-f0-9]{32}$`)
	// A group ride's room (the Group tab's link: protocol.ts newGroupRoomCode): for accounts only.
	groupRoom = regexp.MustCompile(`^grp[a-z0-9]{3,13}$`)
)

// GroupNeedsAccount: what a guest is told at a group ride's door (raceAccess.ts says it the same).
const GroupNeedsAccount = "Group rides are for riders with an account. Signing in is free."

// newRoomCode is a private room's code (the ride-together link's), like the client's.
func newRoomCode() string {
	const alphabet = "abcdefghijkmnpqrstuvwxyz23456789"
	b := make([]byte, 10)
	rand.Read(b)
	for i := range b {
		b[i] = alphabet[int(b[i])%len(alphabet)]
	}
	// Never one that reads as a group ride's (a guest would be turned away).
	if b[0] == 'g' && b[1] == 'r' && b[2] == 'p' {
		return newRoomCode()
	}
	return string(b)
}

// ServeHTTP is the rooms endpoint the game server connects to for each rider. It only accepts
// connections from this machine: the game server is the public face.
func (h *Hub) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	if !h.trusted(r) {
		http.Error(w, "rooms are reached through the game server", http.StatusForbidden)
		return
	}
	// A ride outlasts the server's request timeouts: this connection has no deadlines.
	rc := http.NewResponseController(w)
	rc.SetReadDeadline(time.Time{})
	rc.SetWriteDeadline(time.Time{})
	c, err := websocket.Accept(w, r, &websocket.AcceptOptions{CompressionMode: websocket.CompressionDisabled})
	if err != nil {
		return
	}
	defer c.CloseNow()
	c.SetReadLimit(64 << 10)
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	out := newOutbox(ctx, c, cancel, &h.meter)
	defer out.close()

	helloCtx, helloDone := context.WithTimeout(ctx, 15*time.Second)
	_, data, err := c.Read(helloCtx)
	helloDone()
	if err != nil {
		return
	}
	var hello Hello
	if json.Unmarshal(data, &hello) != nil || hello.T != "hello" {
		out.Send(encode(map[string]string{"t": "err", "msg": "expected hello"}))
		return
	}
	// 1: JSON snapshots; 2: binary ones (a tab opened before a deploy speaks 1).
	if hello.V != 1 && hello.V != 2 {
		out.Send(encode(map[string]string{"t": "err", "msg": "protocol mismatch"}))
		return
	}
	if !idPattern.MatchString(hello.ID) || !mapPattern.MatchString(hello.Map) || (hello.Room != "" && !roomPattern.MatchString(hello.Room)) {
		out.Send(encode(map[string]string{"t": "err", "msg": "bad hello"}))
		return
	}
	// The API's ticket, for this route and room: who the rider is, and the room's scheduled ride.
	var ticket *auth.RideTicket
	if hello.Ticket != "" && h.Tickets != nil {
		if t, err := h.Tickets.ParseTicket(hello.Ticket, time.Now()); err == nil && t.Map == hello.Map && t.Room == hello.Room {
			ticket = &t
		} else {
			// Expired (clocks apart?), signed with another secret, or for another room: the rider
			// rides as a guest. Worth seeing in the log (once a minute at most).
			if now := time.Now().Unix(); now-h.ticketLogAt.Load() >= 60 {
				h.ticketLogAt.Store(now)
				slog.Warn("ride ticket refused", "map", hello.Map, "room", hello.Room, "error", err)
			}
		}
	}
	// Without an invite's code, a rider's own route gets a room of its own: never the open road.
	if hello.Room == "" && customRoute.MatchString(hello.Map) {
		hello.Room = newRoomCode()
	}
	// A runner past its people: refused (the client rides on alone and tries again a while later).
	// The place is taken before the room loads, so a burst of joins can't overshoot.
	if n := h.people.Add(1); h.MaxPeople > 0 && n > int64(h.MaxPeople) {
		h.people.Add(-1)
		out.Send(encode(map[string]string{"t": "err", "code": "full", "msg": "The rooms are full right now: riding on your own until there's a place."}))
		return
	}
	joined := false
	defer func() {
		if !joined {
			h.people.Add(-1)
		}
	}()
	base := hello.Map
	if hello.Room != "" {
		base += "~" + hello.Room
	}
	info := JoinInfo{Binary: hello.V == 2, ID: hello.ID, Name: hello.Name, At: hello.At, Pack: hello.Pack, WeightKg: hello.WeightKg, FTP: hello.FTP, PacerWkg: hello.PacerWkg, Appearance: hello.Appearance, BikeAppearance: hello.BikeAppearance}
	if seatPattern.MatchString(hello.Seat) {
		info.Seat = hello.Seat
	}
	// Starting next to a friend: the account the API vouches is one (the ticket's).
	if ticket != nil {
		info.Near = ticket.Near
	}
	// A public route's room takes MaxRoomPeople; past that the route rides in more rooms (shards),
	// filled in turn, a rider joining a friend starting in the friend's, one coming back to the
	// room holding their seat.
	shard := 1
	if hello.Room == "" {
		shard = h.friendShard(hello.Map, info.Near)
		if n := h.seatShard(base, info.Seat); n > 0 {
			shard = n
		}
	}
	var given *RoomEvent
	if ticket != nil {
		if ticket.UserID != "" {
			info.UserID, info.Name = ticket.UserID, ticket.Name
		}
		info.RaceKg = ticket.RaceKg
		if e := ticket.Event; e != nil {
			given = &RoomEvent{Map: ticket.Map, StartAt: e.StartAt, Kind: e.Kind, Distance: e.Distance, Together: e.Together, Bots: e.Bots, TT: e.TT}
		}
	}
	// No account in the ticket (a guest's, or the API missed the session) but a session cookie
	// came along (this machine's rooms): looked up as before.
	if (ticket == nil || ticket.UserID == "") && hello.Session != "" && h.session != nil {
		if id, name, ok := h.session(ctx, hello.Session); ok {
			info.UserID, info.Name = id, name
			if h.RaceWeight != nil {
				if kg, ok := h.RaceWeight(ctx, id); ok {
					info.RaceKg = kg
				}
			}
		}
	}
	// A group ride is for riders with an account (the owner's call, 2026-10-04): its room (a Group
	// tab's link, or a scheduled group ride's) tells a guest why, and takes them no further. Any
	// other private room a guest rides alone (their own route, a code of their own; Room.Join): one
	// with someone else in it is a group ride too. A scheduled race's they may watch.
	if info.UserID == "" && hello.Room != "" {
		group, event := groupRoom.MatchString(hello.Room) || given != nil && given.Kind == "group", given != nil
		if !group && given == nil && h.EventFor != nil {
			if ev, ok := h.EventFor(ctx, hello.Room); ok {
				group, event = ev.Kind == "group", true
			}
		}
		if group {
			out.Send(encode(map[string]string{"t": "err", "code": "account", "msg": GroupNeedsAccount}))
			return
		}
		info.Alone = !event
	}
	var room *Room
	var rider *Rider
	var key string
	for retired := 0; retired < 3; {
		key = shardKey(base, shard)
		loadCtx, loaded := context.WithTimeout(ctx, 60*time.Second)
		room, err = h.room(loadCtx, key, hello.Map, given)
		loaded()
		if err != nil {
			slog.Warn("room unavailable", "map", hello.Map, "error", err)
			out.Send(encode(map[string]string{"t": "err", "msg": "This route can't be ridden right now."}))
			return
		}
		rider, err = room.Join(out, info)
		if errors.Is(err, ErrRetired) {
			retired++
			continue
		}
		if errors.Is(err, ErrRoomFull) && hello.Room == "" && shard < maxShards {
			shard++
			continue
		}
		break
	}
	if errors.Is(err, ErrRoomFull) {
		out.Send(encode(map[string]string{"t": "err", "code": "roomFull", "msg": "This ride is full (" + strconv.Itoa(h.MaxRoomPeople) + " riders)."}))
		return
	}
	if errors.Is(err, ErrNeedsAccount) {
		out.Send(encode(map[string]string{"t": "err", "code": "account", "msg": GroupNeedsAccount}))
		return
	}
	if err != nil {
		out.Send(encode(map[string]string{"t": "err", "msg": err.Error()}))
		return
	}
	// Ridden: the place is given back when the rider leaves.
	joined = true
	defer h.people.Add(-1)
	if info.UserID != "" {
		h.mu.Lock()
		h.presence[info.UserID] = presence{Where: Where{Map: hello.Map, Room: hello.Room}, conn: hello.ID, key: key}
		h.mu.Unlock()
	}
	for {
		_, data, err := c.Read(ctx)
		if err != nil {
			break
		}
		room.HandleFrom(rider.ID, out, data)
	}
	if room.LeaveConn(rider.ID, out) == 0 {
		h.retireLater(key, room)
	}
	if info.UserID != "" {
		h.mu.Lock()
		if p := h.presence[info.UserID]; p.conn == hello.ID {
			delete(h.presence, info.UserID)
		}
		h.mu.Unlock()
	}
	c.Close(websocket.StatusNormalClosure, "")
}

// outbox queues a rider's messages; a rider too slow to keep up (256 messages behind) is dropped
// and reconnects, rather than holding up the room.
type outbox struct {
	mu     sync.Mutex
	closed bool
	ch     chan []byte
	cancel context.CancelFunc
	done   chan struct{}
}

func newOutbox(ctx context.Context, c *websocket.Conn, cancel context.CancelFunc, meter *Meter) *outbox {
	o := &outbox{ch: make(chan []byte, 256), cancel: cancel, done: make(chan struct{})}
	go func() {
		defer close(o.done)
		for {
			select {
			case <-ctx.Done():
				return
			case msg, ok := <-o.ch:
				if !ok {
					return // closed and drained
				}
				wctx, wdone := context.WithTimeout(ctx, 5*time.Second)
				// A binary snapshot (protocol v2) begins with its frame type, 1: never so a JSON text.
				kind := websocket.MessageText
				if len(msg) > 0 && msg[0] == 1 {
					kind = websocket.MessageBinary
				}
				err := c.Write(wctx, kind, msg)
				wdone()
				if err != nil {
					o.cancel()
					return
				}
				meter.wrote(len(msg))
			}
		}
	}()
	return o
}

// Send queues msg; after close it is dropped.
func (o *outbox) Send(msg []byte) {
	o.mu.Lock()
	defer o.mu.Unlock()
	if o.closed {
		return
	}
	select {
	case o.ch <- msg:
	default:
		o.cancel()
	}
}

// close lets every queued message go out (a second at most), then stops the writer. A message
// queued just before closing (an error, a goodbye) is sent, not cut off mid-write.
func (o *outbox) close() {
	o.mu.Lock()
	if !o.closed {
		o.closed = true
		close(o.ch)
	}
	o.mu.Unlock()
	select {
	case <-o.done:
	case <-time.After(time.Second):
		o.cancel()
		<-o.done
	}
	o.cancel()
}

// HTTPEnvLoader fetches room data from the game server's /api/rooms/env.
func HTTPEnvLoader(gameOrigin string) EnvLoader {
	client := &http.Client{Timeout: 60 * time.Second}
	return func(ctx context.Context, name string) (Env, error) {
		req, err := http.NewRequestWithContext(ctx, http.MethodGet, gameOrigin+"/api/rooms/env?map="+name, nil)
		if err != nil {
			return Env{}, err
		}
		res, err := client.Do(req)
		if err != nil {
			return Env{}, err
		}
		defer res.Body.Close()
		if res.StatusCode != http.StatusOK {
			return Env{}, fmt.Errorf("route %s: game server answered %d", name, res.StatusCode)
		}
		var env Env
		if err := json.NewDecoder(res.Body).Decode(&env); err != nil {
			return Env{}, err
		}
		if !(env.Length > 0) || len(env.Grades) == 0 || len(env.Headwinds) != len(env.Grades) {
			return Env{}, fmt.Errorf("route %s: incomplete room data", name)
		}
		return env, nil
	}
}

// calledRaces: the scheduled races called in this hub, by room key and start, so a room that empties,
// closes and is made again before the start's last minutes are over doesn't call its race twice.
type calledRaces struct {
	mu sync.Mutex
	m  map[string]int64
}

// once is true the first time a race (a room key and a start) is called.
func (c *calledRaces) once(key string, startAt int64) bool {
	c.mu.Lock()
	defer c.mu.Unlock()
	if c.m == nil {
		c.m = map[string]int64{}
	}
	k := key + "|" + strconv.FormatInt(startAt, 10)
	if _, ok := c.m[k]; ok {
		return false
	}
	for old, at := range c.m {
		if at < startAt-24*60*60*1000 {
			delete(c.m, old)
		}
	}
	c.m[k] = startAt
	return true
}

// release forgets a race that was called but never ran (its countdown emptied): it may be called again.
func (c *calledRaces) release(key string, startAt int64) {
	c.mu.Lock()
	defer c.mu.Unlock()
	delete(c.m, key+"|"+strconv.FormatInt(startAt, 10))
}
